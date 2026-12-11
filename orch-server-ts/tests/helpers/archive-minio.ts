import { spawnSync } from "node:child_process";
import { startTestContainer, type PostgresTestContainerLease } from "../../../packages/db-schema/scripts/postgres-test-container.mjs";
import { signedFetch } from "../../src/runtime/live_board_asset_storage.js";

export const canRunMinio = Boolean(process.env.ARCHIVE_TEST_S3_ENDPOINT) || spawnSync("docker", ["info"], { stdio: "ignore", timeout: 5000 }).status === 0;
export async function startArchiveMinio() {
  const accessKeyId = process.env.ARCHIVE_TEST_S3_ACCESS_KEY ?? "archive-test-access";
  const secretAccessKey = process.env.ARCHIVE_TEST_S3_SECRET_KEY ?? "archive-test-secret";
  const bucket = process.env.ARCHIVE_TEST_S3_BUCKET ?? "archive-test";
  let container: PostgresTestContainerLease | undefined;
  let endpoint = process.env.ARCHIVE_TEST_S3_ENDPOINT;
  if (!endpoint) {
    container = startTestContainer({ image: "cgr.dev/chainguard/minio:latest", containerPort: 9000,
      env: { MINIO_ROOT_USER: accessKeyId, MINIO_ROOT_PASSWORD: secretAccessKey }, command: ["server", "/tmp/data"] });
    endpoint = `http://127.0.0.1:${container.port}`;
  }
  const config = { endpoint, accessKeyId, secretAccessKey, bucket, region: "us-east-1", forcePathStyle: true };
  const stop = () => { container?.stop(); };
  try {
    let response: Response | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        response = await signedFetch(config, { method: "PUT", storageKey: "", body: "" });
        if (response.ok || response.status === 409) break;
      } catch { response = undefined; }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (!response || (!response.ok && response.status !== 409)) throw new Error(`MinIO bucket setup failed: ${response?.status}`);
    return { config, stop };
  } catch (error) { stop(); throw error; }
}
