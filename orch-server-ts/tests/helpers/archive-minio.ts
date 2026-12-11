import { execFileSync, spawnSync } from "node:child_process";
import { signedFetch } from "../../src/runtime/live_board_asset_storage.js";

export const canRunMinio = Boolean(process.env.ARCHIVE_TEST_S3_ENDPOINT) || spawnSync("docker", ["info"], { stdio: "ignore", timeout: 5000 }).status === 0;
export async function startArchiveMinio() {
  const accessKeyId = process.env.ARCHIVE_TEST_S3_ACCESS_KEY ?? "archive-test-access";
  const secretAccessKey = process.env.ARCHIVE_TEST_S3_SECRET_KEY ?? "archive-test-secret";
  const bucket = process.env.ARCHIVE_TEST_S3_BUCKET ?? "archive-test";
  let containerId: string | undefined;
  let endpoint = process.env.ARCHIVE_TEST_S3_ENDPOINT;
  if (!endpoint) {
    containerId = execFileSync("docker", ["run", "--rm", "-d", "--label", "soulstream-test-harness=1", "-e", `MINIO_ROOT_USER=${accessKeyId}`, "-e", `MINIO_ROOT_PASSWORD=${secretAccessKey}`, "-p", "127.0.0.1::9000", "chainguard/minio:latest", "server", "/data"], { encoding: "utf8" }).trim();
    const mapping = execFileSync("docker", ["port", containerId, "9000/tcp"], { encoding: "utf8" }).trim();
    endpoint = `http://127.0.0.1:${mapping.match(/:(\d+)$/)![1]}`;
  }
  const config = { endpoint, accessKeyId, secretAccessKey, bucket, region: "us-east-1", forcePathStyle: true };
  const stop = () => { if (containerId) execFileSync("docker", ["rm", "-f", "-v", containerId], { stdio: "ignore" }); };
  try {
    let response: Response | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { response = await signedFetch(config, { method: "PUT", storageKey: "", body: "" }); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 200)); }
    }
    if (!response || (!response.ok && response.status !== 409)) throw new Error(`MinIO bucket setup failed: ${response?.status}`);
    return { config, stop };
  } catch (error) { stop(); throw error; }
}
