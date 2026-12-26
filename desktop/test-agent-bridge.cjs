const assert = require("node:assert/strict");
const http = require("node:http");
const {
  detectAgents,
  generateViaAgent,
  testAgentConnection,
  normalizeChatCompletionsUrl,
  isLoopbackUrl,
  stripThinkTags,
} = require("./agent-bridge.cjs");

async function run() {
  // 1. URL 规范化与 SSRF 本地回环校验
  assert.equal(
    normalizeChatCompletionsUrl("https://ark.cn-beijing.volces.com/api/v3"),
    "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
  );
  assert.equal(
    normalizeChatCompletionsUrl("https://api.deepseek.com"),
    "https://api.deepseek.com/v1/chat/completions",
  );
  assert.equal(
    normalizeChatCompletionsUrl("http://127.0.0.1:11434/v1/chat/completions"),
    "http://127.0.0.1:11434/v1/chat/completions",
  );
  assert.equal(isLoopbackUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(isLoopbackUrl("http://localhost:1234/v1"), true);
  assert.equal(isLoopbackUrl("https://example.com/v1"), false);
  assert.equal(stripThinkTags("<think>abc</think>\nA| 哈哈放心"), "A| 哈哈放心");

  // 2. Ollama 通道拒绝非本机地址（防 SSRF）
  await assert.rejects(
    () =>
      generateViaAgent(
        { mode: "ollama", baseUrl: "https://evil.example.com/v1", model: "qwen3.5:9b" },
        { system: "s", user: "u" },
      ),
    /仅允许连接 127\.0\.0\.1/,
  );

  // 3. Mock OpenAI 兼容服务端（覆盖豆包 Ark / Ollama / OpenAI 兼容统一逻辑）
  let receivedPayload = null;
  let receivedAuth = "";
  const mockSrv = http.createServer((req, res) => {
    receivedAuth = req.headers.authorization || "";
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      receivedPayload = JSON.parse(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: "doubao-seed-1.6-pro",
          choices: [
            {
              message: {
                content:
                  "<think>先抓词再反抛</think>\n读心| 她在试探框架\nA| 话术是批发的，审美可是限量的\nB| 碰上聊得来的才多说两句\nC| 线上说不清，周末喝杯咖啡验验",
              },
            },
          ],
        }),
      );
    });
  });

  await new Promise((r) => mockSrv.listen(0, "127.0.0.1", r));
  const { port } = mockSrv.address();
  try {
    const out = await generateViaAgent(
      {
        mode: "doubao_ark",
        baseUrl: `http://127.0.0.1:${port}/api/v3`,
        apiKey: "ark-test-key",
        model: "ep-test-doubao",
      },
      {
        system: "SYS",
        few_shot: [{ role: "user", content: "U0" }, { role: "assistant", content: "A0" }],
        user: "U1",
      },
    );
    assert.equal(out.ok, true);
    assert.equal(receivedAuth, "Bearer ark-test-key");
    assert.equal(receivedPayload.model, "ep-test-doubao");
    assert.equal(receivedPayload.messages.length, 4);
    assert.doesNotMatch(out.raw, /<think>/);
    assert.match(out.raw, /A\| 话术是批发的/);

    const ping = await testAgentConnection({
      mode: "ollama",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "banju-mikey-9b",
    });
    assert.equal(ping.ok, true);
    assert.match(ping.sample, /话术是批发的/);
  } finally {
    mockSrv.close();
  }

  // 4. 剪贴板零风控模式
  let copied = "";
  const clipRes = await generateViaAgent(
    { mode: "clipboard" },
    { merged_prompt: "PROMPT_V6_MERGED", battleground_name: "海王废测" },
    (txt) => {
      copied = txt;
    },
  );
  assert.equal(clipRes.awaitingClipboard, true);
  assert.equal(copied, "PROMPT_V6_MERGED");

  // 5. 探测本机环境（无异常）
  const det = await detectAgents();
  assert.equal(det.ok, true);
  assert.ok(Array.isArray(det.clis) && det.clis.length === 4);

  console.log("ALL 5 DESKTOP UNIVERSAL AGENT BRIDGE TESTS PASSED!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
