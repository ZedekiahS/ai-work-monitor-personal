import assert from "node:assert/strict";
import { test } from "node:test";
import { hasEmbeddedCredential } from "../core/embedded-credential.js";

test("identifies literal credentials in config, instructions and scripts without knowing the provider", () => {
  const fixtures = [
    JSON.stringify({ options: { apiKey: "fixture value with spaces" } }),
    'client_secret = "fixture-for-local-test"',
    'client_secret = """fixture marker"""',
    "client_secret: |-\n  another-fixture-marker",
    "OPENAI_API_KEY=fixture-only-001",
    "access_token: fixture-api-token",
    "password: correct.horse.7248",
    'token: "${TOKEN:-literal-fixture}"',
    "token: ${TOKEN:-literal-fixture}",
    'token: "${TOKEN:literal.fixture}"',
    "const password = 'fixture';",
    'header: "authorization: bearer ABCD1234fixture5678"',
    "-----BEGIN OPENSSH PRIVATE KEY-----\n" + "RklYVFVSRVJJSFRIRVJF\n-----END OPENSSH PRIVATE KEY-----",
    JSON.stringify({ note: "-----BEGIN PRIVATE KEY-----\r\nRklYVFVSRVJJSFRIRVJF\r\n-----END PRIVATE KEY-----" }),
    "prefix ghp_" + "a1B2".repeat(6),
    "prefix sk-ant-" + "Ab09".repeat(6),
    "prefix eyJmaXh0dXJl.aaaaaaaa.bbbbbbbb",
  ];
  for (const [index, fixture] of fixtures.entries()) {
    assert.equal(hasEmbeddedCredential(fixture), true, "missed fixture " + index);
    assert.equal(hasEmbeddedCredential(fixture), true, "repeat scan " + index);
  }
});

test("allows environment references, code, templates, paths and ordinary documentation", () => {
  const fixtures = [
    '{"apiKey":"${OPENAI_API_KEY}"}',
    "access_token: ${ACCESS_TOKEN}",
    'token: "${{ secrets.GH_TOKEN }}"',
    "password = '%DATABASE_PASSWORD%'",
    'secret: "{{ app_secret }}"',
    "password: <your-password>",
    'api_key = "YOUR_OPENAI_API_KEY_HERE"',
    "Authorization: Bearer YOUR_ACCESS_TOKEN",
    "const apiKey = process.env.OPENAI_API_KEY;",
    "access_token = os.environ.get('ACCESS_TOKEN')",
    "x = {password: config.password, apiKey: getKey(), credentials: {}}",
    "function setPassword(password: string) {}",
    "if (apiKey === expected) { return true; }",
    "max_tokens: 10000\nread /Users/user/config as user@example.test",
    "sk-" + "x".repeat(40),
  ];
  for (const [index, fixture] of fixtures.entries()) {
    assert.equal(hasEmbeddedCredential(fixture), false, "blocked fixture " + index);
  }
  assert.equal(hasEmbeddedCredential("api_key = DEFAULT_KEY_NAME", "example.py"), false);
  assert.equal(hasEmbeddedCredential("api_key: DEFAULT_KEY_NAME", "example.yml"), true);
  assert.equal(hasEmbeddedCredential("api_key = 'literal-fixture'", "example.py"), true);
  assert.equal(hasEmbeddedCredential("const token = '/' + segment", "lexer.js"), false);
  assert.equal(hasEmbeddedCredential("const token = parser.current || fallback", "lexer.js"), false);
  assert.equal(hasEmbeddedCredential("const attr = ' token=\"' + value + '\"'", "renderer.js"), false);
  assert.equal(hasEmbeddedCredential('const attr = \x60 token="${value}"\x60', "renderer.js"), false);
  assert.equal(hasEmbeddedCredential("fetch('/items?access_token=' + runtimeToken + '&n=1')", "client.js"), false);
  assert.equal(hasEmbeddedCredential("fetch('/items?access_token=actual-literal&n=1')", "client.js"), true);
  assert.equal(hasEmbeddedCredential("fetch('/items?token=abc123')", "client.js"), true);
  assert.equal(hasEmbeddedCredential('{"token":"literal-fixture"}', "config.json"), true);
});

test("scans long unbroken asset text and still checks its last bytes", () => {
  const asset = "a-b.".repeat(4 * 1024 * 1024 - 20);
  assert.equal(hasEmbeddedCredential(asset), false);
  assert.equal(hasEmbeddedCredential(asset + '\n{"apiKey":"near-the-end"}'), true);
  assert.equal(hasEmbeddedCredential("eyJ-".repeat(4 * 1024 * 1024)), false);
});
