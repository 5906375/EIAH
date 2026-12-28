import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";

export function mockPrefixStorage(t: TestContext) {
  const env = {
    STORAGE_PROVIDER: "object",
    OBJECT_STORAGE_ADAPTER: "s3-compatible",
    OBJECT_STORAGE_ENDPOINT: "http://127.0.0.1:1",
    OBJECT_STORAGE_REGION: "sa-east-1",
    OBJECT_STORAGE_BUCKET: "fake-staging",
    OBJECT_STORAGE_PREFIX: "staging/uploads",
    OBJECT_STORAGE_ACCESS_KEY_ID: "fake",
    OBJECT_STORAGE_SECRET_ACCESS_KEY: "fake",
    OBJECT_STORAGE_FORCE_PATH_STYLE: "true",
  };
  const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const data = new Map<string, Buffer>();
  const writes: string[] = [];
  t.mock.method(S3Client.prototype, "send", async (cmd: unknown) => {
    if (cmd instanceof PutObjectCommand || cmd instanceof GetObjectCommand || cmd instanceof HeadObjectCommand) {
      const key = cmd.input.Key;
      assert.equal(cmd.input.Bucket, env.OBJECT_STORAGE_BUCKET);
      assert.ok(key);
      assert.ok(key.startsWith(env.OBJECT_STORAGE_PREFIX + "/"));
      if (cmd instanceof PutObjectCommand) {
        const body = cmd.input.Body;
        assert.ok(Buffer.isBuffer(body));
        data.set(key, Buffer.from(body));
        writes.push(key);
        return {};
      }
      const body = data.get(key);
      if (body === undefined) throw Object.assign(new Error("missing"), { name: "NotFound" });
      if (cmd instanceof HeadObjectCommand) return {};
      return { Body: { transformToByteArray: async () => Buffer.from(body) } };
    }
    throw new Error("Unexpected S3 command");
  });
  Object.assign(process.env, env);
  return { data, writes };
}
