import { preview } from 'vite';

let release;
await preview({
  preview: { host: '127.0.0.1', port: 4201, strictPort: true },
  plugins: [{ name: 'config-dialog-sw-test', configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = request.url?.split('?')[0];
      if (url === '/__test/waiting-sw') {
        response.end(release ? 'waiting' : 'not waiting');
      } else if (url === '/__test/release-sw') {
        release?.();
        release = undefined;
        response.end('released');
      } else if (url === '/sw.js') {
        release = next;
      } else next();
    });
  } }],
});
