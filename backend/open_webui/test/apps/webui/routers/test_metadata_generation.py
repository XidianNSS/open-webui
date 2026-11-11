"""Run real task/handler functions with isolated imports and fake I/O.

Extract definitions from their source modules to avoid importing the production
database, retrieval models, plugins and network clients in this unit suite.
Prompt rendering and orchestration are the actual implementation, not replicas.
Run directly with Python's unittest; no live WebUI account or model is needed.
"""
import ast
import asyncio
import copy
import json
import logging
import math
from datetime import datetime
from enum import Enum
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock

from fastapi import HTTPException
from starlette.responses import JSONResponse


ROOT = Path(__file__).resolve().parents[4]


def load_definitions(path, names, namespace):
    parsed = ast.parse(path.read_text())
    nodes = []
    for node in parsed.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name in names:
            node.decorator_list = []
            nodes.append(node)
        elif isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in names for t in node.targets):
            nodes.append(node)
    found = {getattr(node, 'name', None) or node.targets[0].id for node in nodes}
    assert set(names) == found, (path, set(names) - found)
    future = ast.ImportFrom(module='__future__', names=[ast.alias(name='annotations')], level=0)
    module = ast.fix_missing_locations(ast.Module(body=[future, *nodes], type_ignores=[]))
    exec(compile(module, str(path), 'exec'), namespace)


class MetadataGenerationTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        import re

        ns = {'Enum': Enum, 'json': json, 're': re, 'math': math, 'datetime': datetime,
              'JSONResponse': JSONResponse, 'HTTPException': HTTPException,
              'Depends': lambda dependency: None, 'get_verified_user': lambda: None,
              'status': SimpleNamespace(HTTP_200_OK=200, HTTP_400_BAD_REQUEST=400,
                                        HTTP_404_NOT_FOUND=404, HTTP_500_INTERNAL_SERVER_ERROR=500),
              'log': logging.getLogger(__name__)}
        load_definitions(ROOT / 'constants.py', ['TASKS'], ns)
        load_definitions(ROOT / 'config.py', ['DEFAULT_TITLE_GENERATION_PROMPT_TEMPLATE',
                                            'DEFAULT_TAGS_GENERATION_PROMPT_TEMPLATE'], ns)
        load_definitions(ROOT / 'utils/misc.py', ['get_message_list', 'get_messages_content',
                         'get_last_user_message_item', 'get_content_from_message', 'get_last_user_message'], ns)
        load_definitions(ROOT / 'utils/task.py', ['get_task_model_id', 'prompt_template',
                         'replace_prompt_variable', 'truncate_content', 'apply_content_filter',
                         'replace_messages_variable', 'title_generation_template', 'tags_generation_template'], ns)
        load_definitions(ROOT / 'routers/tasks.py', ['generate_title', '_generate_title_completion',
                         'generate_title_and_tags', 'generate_chat_tags'], ns)
        load_definitions(ROOT / 'utils/middleware.py', ['background_tasks_handler'], ns)
        self.ns = ns
        self.config = SimpleNamespace(
            ENABLE_TITLE_GENERATION=True, ENABLE_TAGS_GENERATION=True,
            TITLE_GENERATION_PROMPT_TEMPLATE='', TAGS_GENERATION_PROMPT_TEMPLATE='',
            TASK_MODEL='', TASK_MODEL_EXTERNAL='',
        )
        self.models = {'model': {'connection_type': 'external', 'owned_by': 'openai'}}
        self.request = SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(config=self.config, MODELS=self.models)),
            state=SimpleNamespace(metadata={'request_marker': 'preserved'}),
        )
        self.user = SimpleNamespace(email='isolated@example.invalid')
        self.messages = [
            {'id': 'u', 'role': 'user', 'content': '介绍肯尼迪', 'parentId': None},
            {'id': 'a', 'role': 'assistant', 'content': '这是正式回答。', 'parentId': 'u', 'model': 'model'},
        ]
        self.chats = SimpleNamespace(
            get_messages_map_by_chat_id=Mock(side_effect=lambda chat_id: {m['id']: m for m in self.messages}),
            update_chat_title_by_id=Mock(), update_chat_tags_by_id=Mock(),
            upsert_message_to_chat_by_id_and_message_id=Mock(),
        )
        self.completion = AsyncMock(return_value={
            'choices': [{'message': {'content': json.dumps({'title': '人物介绍', 'tags': ['历史', '人物']})}}]
        })

        async def pipeline(request, payload, user, models):
            return payload

        self.pipeline = AsyncMock(side_effect=pipeline)
        self.emitter = AsyncMock()
        ns.update(Chats=self.chats, generate_chat_completion=self.completion,
                  process_pipeline_inlet_filter=self.pipeline, generate_follow_ups=AsyncMock(return_value=None))

    async def run_handler(self, *, title=True, tags=True, chat_id='chat', **extra_tasks):
        await self.ns['background_tasks_handler']({
            'request': self.request, 'form_data': {'model': 'model', 'messages': copy.deepcopy(self.messages)},
            'user': self.user, 'metadata': {'chat_id': chat_id, 'message_id': 'a'},
            'tasks': {'title_generation': title, 'tags_generation': tags, **extra_tasks},
            'event_emitter': self.emitter,
        })

    def payload(self):
        self.completion.assert_awaited_once()
        return self.completion.await_args.kwargs['form_data']

    async def test_combined_call_updates_both_fields_and_preserves_payload_settings(self):
        await self.run_handler()
        payload = self.payload()
        self.pipeline.assert_awaited_once()
        self.assertEqual(payload['model'], 'model')
        self.assertIs(payload['stream'], False)
        self.assertEqual(payload['max_completion_tokens'], 1000)
        self.assertEqual(payload['metadata']['request_marker'], 'preserved')
        self.assertEqual(payload['metadata']['chat_id'], 'chat')
        self.assertIs(self.completion.await_args.kwargs['user'], self.user)
        self.chats.update_chat_title_by_id.assert_called_once_with('chat', '人物介绍')
        self.chats.update_chat_tags_by_id.assert_called_once_with('chat', ['历史', '人物'], self.user)
        self.assertEqual([x.args[0]['type'] for x in self.emitter.await_args_list], ['chat:title', 'chat:tags'])

    async def test_existing_prompts_and_long_history_are_not_truncated_or_mutated(self):
        self.messages[0]['content'] = '用户问题' * 1000
        self.messages[1]['content'] = '<think>保留当前输入范围</think>' + '回答' * 1000
        before = copy.deepcopy(self.messages)
        title_prompt = self.ns['title_generation_template'](
            self.ns['DEFAULT_TITLE_GENERATION_PROMPT_TEMPLATE'], self.messages, self.user)
        tags_prompt = self.ns['tags_generation_template'](
            self.ns['DEFAULT_TAGS_GENERATION_PROMPT_TEMPLATE'], self.messages, self.user)
        await self.run_handler()
        content = self.payload()['messages'][0]['content']
        self.assertIn(title_prompt, content)
        self.assertIn(tags_prompt, content)
        self.assertEqual(self.messages, before)

    async def test_custom_prompts_model_override_and_limit_are_preserved(self):
        self.config.TITLE_GENERATION_PROMPT_TEMPLATE = '自定义标题 {{MESSAGES:END:2}}'
        self.config.TAGS_GENERATION_PROMPT_TEMPLATE = '自定义标签 {{MESSAGES:END:6}}'
        self.config.TASK_MODEL_EXTERNAL = 'task-model'
        self.models['task-model'] = {'owned_by': 'ollama', 'info': {'params': {'max_tokens': 256}}}
        await self.run_handler()
        payload = self.payload()
        self.assertEqual(payload['model'], 'task-model')
        self.assertEqual(payload['max_tokens'], 256)
        self.assertNotIn('max_completion_tokens', payload)
        self.assertIn('自定义标题', payload['messages'][0]['content'])
        self.assertIn('自定义标签', payload['messages'][0]['content'])

    async def test_title_only_keeps_original_single_call(self):
        await self.run_handler(tags=False)
        self.assertNotIn('<tags_task>', self.payload()['messages'][0]['content'])
        self.chats.update_chat_tags_by_id.assert_not_called()

    async def test_local_task_model_selection_is_preserved(self):
        self.models['model']['connection_type'] = 'local'
        self.models['local-task'] = {'owned_by': 'ollama'}
        self.config.TASK_MODEL = 'local-task'
        self.config.TASK_MODEL_EXTERNAL = 'unused-external'
        await self.run_handler()
        self.assertEqual(self.payload()['model'], 'local-task')

    async def test_direct_request_uses_its_own_model_and_parameters(self):
        self.request.state.direct = True
        self.request.state.model = {'id': 'model', 'owned_by': 'openai', 'info': {'params': {'max_tokens': 123}}}
        self.config.TASK_MODEL_EXTERNAL = 'other'
        self.models['other'] = {'owned_by': 'openai'}
        await self.run_handler()
        self.assertEqual(self.payload()['model'], 'model')
        self.assertEqual(self.payload()['max_completion_tokens'], 123)

    async def test_title_and_tags_keep_their_different_history_windows(self):
        older = [
            {'id': 'u0', 'role': 'user', 'parentId': None, 'content': 'OLDER QUESTION ZERO'},
            {'id': 'a0', 'role': 'assistant', 'parentId': 'u0', 'content': 'OLDER ANSWER ZERO', 'model': 'model'},
            {'id': 'u1', 'role': 'user', 'parentId': 'a0', 'content': 'OLDER QUESTION ONE'},
            {'id': 'a1', 'role': 'assistant', 'parentId': 'u1', 'content': 'OLDER ANSWER ONE', 'model': 'model'},
        ]
        self.messages[0]['parentId'] = 'a1'
        self.messages = older + self.messages
        await self.run_handler()
        content = self.payload()['messages'][0]['content']
        title_block = content.split('<title_task>\n', 1)[1].split('\n</title_task>', 1)[0]
        tags_block = content.split('<tags_task>\n', 1)[1].split('\n</tags_task>', 1)[0]
        self.assertNotIn('OLDER QUESTION ZERO', title_block)
        self.assertIn('OLDER QUESTION ZERO', tags_block)
        self.assertIn('介绍肯尼迪', title_block)
        self.assertIn('介绍肯尼迪', tags_block)

    async def test_tags_only_keeps_original_budget_and_single_call(self):
        await self.run_handler(title=False)
        payload = self.payload()
        self.assertNotIn('max_tokens', payload)
        self.assertNotIn('max_completion_tokens', payload)
        self.chats.update_chat_title_by_id.assert_called_once_with('chat', '介绍肯尼迪')

    async def test_global_switches_do_not_enable_disabled_tasks(self):
        for enabled_title, enabled_tags, calls in [(True, False, 1), (False, True, 1), (False, False, 0)]:
            with self.subTest(title=enabled_title, tags=enabled_tags):
                self.completion.reset_mock()
                self.config.ENABLE_TITLE_GENERATION = enabled_title
                self.config.ENABLE_TAGS_GENERATION = enabled_tags
                await self.run_handler()
                self.assertEqual(self.completion.await_count, calls)

    async def test_temporary_chat_and_disabled_tasks_make_no_call(self):
        await self.run_handler(chat_id='local:chat')
        await self.run_handler(title=False, tags=False)
        self.completion.assert_not_awaited()

    async def test_invalid_combined_json_does_not_fall_back_to_more_model_calls(self):
        self.completion.return_value = {'choices': [{'message': {'content': 'bad JSON'}}]}
        await self.run_handler()
        self.completion.assert_awaited_once()
        self.chats.update_chat_title_by_id.assert_called_once_with('chat', '介绍肯尼迪')
        self.chats.update_chat_tags_by_id.assert_not_called()

    async def test_completion_failure_does_not_dispatch_second_request(self):
        self.completion.side_effect = RuntimeError('isolated backend failure')
        await self.run_handler()
        self.completion.assert_awaited_once()
        self.chats.update_chat_tags_by_id.assert_not_called()

    async def test_reasoning_content_and_fenced_json_use_existing_parsing(self):
        self.completion.return_value = {'choices': [{'message': {
            'content': '', 'reasoning_content': '```json\n{"title":"标题","tags":["标签"]}\n```',
        }}]}
        await self.run_handler()
        self.completion.assert_awaited_once()
        self.chats.update_chat_title_by_id.assert_called_once_with('chat', '标题')
        self.chats.update_chat_tags_by_id.assert_called_once_with('chat', ['标签'], self.user)

    async def test_handler_remains_active_until_combined_request_finishes(self):
        entered, release = asyncio.Event(), asyncio.Event()
        response = self.completion.return_value

        async def wait(*args, **kwargs):
            entered.set()
            await release.wait()
            return response

        self.completion.side_effect = wait
        task = asyncio.create_task(self.run_handler())
        await asyncio.wait_for(entered.wait(), 1)
        try:
            self.assertFalse(task.done())
            self.chats.update_chat_title_by_id.assert_not_called()
            self.chats.update_chat_tags_by_id.assert_not_called()
        finally:
            release.set()
            await task
        self.chats.update_chat_title_by_id.assert_called_once()
        self.chats.update_chat_tags_by_id.assert_called_once()

    async def test_cancellation_propagates_without_second_dispatch(self):
        entered, closed = asyncio.Event(), asyncio.Event()

        async def wait(*args, **kwargs):
            try:
                entered.set()
                await asyncio.Event().wait()
            finally:
                closed.set()

        self.completion.side_effect = wait
        task = asyncio.create_task(self.run_handler())
        await asyncio.wait_for(entered.wait(), 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(closed.is_set())
        self.completion.assert_awaited_once()
        self.chats.update_chat_title_by_id.assert_not_called()
        self.chats.update_chat_tags_by_id.assert_not_called()

    async def test_public_title_helper_still_returns_title_only_prompt(self):
        await self.ns['generate_title'](self.request, {'model': 'model', 'messages': self.messages}, self.user)
        self.assertNotIn('<tags_task>', self.payload()['messages'][0]['content'])


if __name__ == '__main__':
    unittest.main()
