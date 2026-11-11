// Web Locks require a secure context; the deployed LAN frontend uses HTTP.
// IndexedDB read/write transactions provide an atomic lease on that origin too.
export const withPreparationLock = async <T>(
	work: (assertOwned: () => Promise<void>) => Promise<T>
): Promise<T> => {
	if (window.navigator?.locks) {
		return await window.navigator.locks.request(
			'modelsplit-model-preparation',
			{ ifAvailable: true },
			async (lock) => {
				if (!lock) throw new Error('另一页面正在准备模型，请等待完成后重试');
				return await work(async () => {});
			}
		);
	}
	if (!window.indexedDB) throw new Error('浏览器无法协调模型切换，请启用本站存储后重试');
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = window.indexedDB.open('modelsplit-runtime-control', 1);
		request.onupgradeneeded = () => request.result.createObjectStore('locks');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(new Error('无法打开模型切换锁，请检查本站存储权限'));
		request.onblocked = () => reject(new Error('模型切换锁升级被其他页面阻塞，请关闭旧页面后重试'));
	});
	const owner = `${Date.now()}-${Math.random()}`;
	const leaseMs = 10 * 1000; // A crashed document must not strand the next tab for minutes.
	const transact = (action: 'acquire' | 'renew' | 'release') =>
		new Promise<void>((resolve, reject) => {
			const transaction = db.transaction('locks', 'readwrite');
			const store = transaction.objectStore('locks');
			const request = store.get('preparation');
			let error: Error | null = null;
			request.onsuccess = () => {
				const current = request.result;
				if (action === 'release') {
					if (current?.owner === owner) store.delete('preparation');
				} else if (
					action === 'acquire'
						? current && current.expiresAt > Date.now()
						: current?.owner !== owner || current.expiresAt <= Date.now()
				) {
					error = new Error('另一页面正在准备模型；若刚刷新页面，请等待最多 10 秒后重试');
					transaction.abort();
				} else store.put({ owner, expiresAt: Date.now() + leaseMs }, 'preparation');
			};
			transaction.oncomplete = () => resolve();
			transaction.onerror = transaction.onabort = () =>
				reject(error ?? new Error('模型切换锁不可用，请稍后重试'));
		});
	let renewalTimer: ReturnType<typeof setInterval> | null = null;
	const releaseOnHide = () => {
		void transact('release').catch(() => {});
	};
	try {
		await transact('acquire');
		window.addEventListener('pagehide', releaseOnHide);
		renewalTimer = setInterval(() => {
			void transact('renew').catch(() => {});
		}, 3000);
		return await work(() => transact('renew'));
	} finally {
		if (renewalTimer !== null) clearInterval(renewalTimer);
		window.removeEventListener('pagehide', releaseOnHide);
		try {
			await transact('release');
		} finally {
			db.close();
		}
	}
};
