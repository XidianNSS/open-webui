import asyncio
import logging
import os

import aiohttp
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from open_webui.utils.auth import get_verified_user


log = logging.getLogger(__name__)
router = APIRouter()


class TextClassificationRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')

    model_name: str = Field(default='BERT-Base-Uncased', min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=16384)


def _coordinator_base_url() -> str:
    value = os.environ.get(
        'MODELSPLIT_COORDINATOR_BASE_URL',
        'http://127.0.0.1:9000',
    ).strip()
    if not value.startswith(('http://', 'https://')):
        raise HTTPException(
            status_code=503,
            detail='ModelSplit Coordinator 地址配置无效',
        )
    return value.rstrip('/')


def _request_timeout_seconds() -> float:
    raw = os.environ.get('MODELSPLIT_REQUEST_TIMEOUT_SECONDS', '120')
    try:
        return min(max(float(raw), 1.0), 600.0)
    except ValueError:
        return 120.0


@router.post('/text-classification')
async def text_classification(
    form_data: TextClassificationRequest,
    _user=Depends(get_verified_user),
):
    """Proxy authenticated users to the fixed local ModelSplit Coordinator."""
    url = f'{_coordinator_base_url()}/text_classification'
    timeout = aiohttp.ClientTimeout(total=_request_timeout_seconds())

    try:
        async with aiohttp.ClientSession(timeout=timeout, trust_env=False) as session:
            async with session.post(
                url,
                json=form_data.model_dump(),
                headers={'Content-Type': 'application/json'},
            ) as response:
                try:
                    payload = await response.json()
                except (aiohttp.ContentTypeError, ValueError):
                    payload = {'detail': await response.text() or 'ModelSplit 返回了无效响应'}

                if response.status >= 400:
                    return JSONResponse(status_code=response.status, content=payload)
                return payload
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail='ModelSplit 文本分类请求超时') from exc
    except aiohttp.ClientError as exc:
        log.warning('ModelSplit classification proxy failed: %s', exc)
        raise HTTPException(status_code=502, detail='无法连接本机 ModelSplit Coordinator') from exc
