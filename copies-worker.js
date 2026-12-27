// Читает чат в отдельном потоке: разбор 50 МБ не подвешивает страницу, а наружу уходит только краткая опись.
import { readAbout } from './copies-reader.js';

self.addEventListener('message', async ({ data }) => {
    try {
        self.postMessage({ job: data.job, about: await readAbout(data.request) });
    } catch (error) {
        self.postMessage({ job: data.job, error: String(error?.message ?? error), status: error?.status });
    }
});
self.postMessage({ ready: true });
