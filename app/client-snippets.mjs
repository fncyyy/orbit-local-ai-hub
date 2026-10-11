// Connection snippets never embed a key; each reads ORBIT_API_KEY from the environment.
export function clientSnippets(endpoint, model = "current") {
  const base = endpoint.replace(/\/$/, "");
  return [
    {
      id: "embeddings",
      label: "Embeddings",
      language: "python",
      code: [
        "# Launch a compatible embedding model with Embeddings enabled in Inference.",
        "import os",
        "from openai import OpenAI",
        "",
        `client = OpenAI(base_url="${base}", api_key=os.environ["ORBIT_API_KEY"])`,
        `result = client.embeddings.create(model="${model}", input="Text to embed")`,
        "print(result.data[0].embedding)",
      ].join("\n"),
    },
    {
      id: "curl",
      label: "curl",
      language: "bash",
      code: [
        `curl '${base}/chat/completions' \\`,
        '  -H "Authorization: Bearer $ORBIT_API_KEY" \\',
        "  -H 'Content-Type: application/json' \\",
        `  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}],"max_tokens":128}'`,
      ].join("\n"),
    },
    {
      id: "python",
      label: "Python",
      language: "python",
      code: [
        "# pip install openai",
        "import os",
        "from openai import OpenAI",
        "",
        `client = OpenAI(base_url="${base}", api_key=os.environ["ORBIT_API_KEY"])`,
        "reply = client.chat.completions.create(",
        `    model="${model}",`,
        '    messages=[{"role": "user", "content": "Hello"}],',
        "    max_tokens=128,",
        ")",
        "print(reply.choices[0].message.content)",
      ].join("\n"),
    },
    {
      id: "javascript",
      label: "JavaScript",
      language: "javascript",
      code: [
        "// npm install openai",
        'import OpenAI from "openai";',
        "",
        `const client = new OpenAI({ baseURL: "${base}", apiKey: process.env.ORBIT_API_KEY });`,
        "const reply = await client.chat.completions.create({",
        `  model: "${model}",`,
        '  messages: [{ role: "user", content: "Hello" }],',
        "  max_tokens: 128,",
        "});",
        "console.log(reply.choices[0].message.content);",
      ].join("\n"),
    },
    {
      id: "env",
      label: "Env vars",
      language: "bash",
      code: [
        "# Many OpenAI-compatible tools (Aider, LiteLLM, LangChain) read these.",
        `export OPENAI_API_BASE='${base}'`,
        `export OPENAI_BASE_URL='${base}'`,
        'export OPENAI_API_KEY="$ORBIT_API_KEY"',
        `# Use the model name: ${model}`,
      ].join("\n"),
    },
    {
      id: "continue",
      label: "Continue",
      language: "yaml",
      code: [
        "# ~/.continue/config.yaml",
        "models:",
        "  - name: Orbit",
        "    provider: openai",
        `    model: ${model}`,
        `    apiBase: ${base}`,
        "    apiKey: ${{ secrets.ORBIT_API_KEY }}",
        "    roles: [chat, edit, apply]",
      ].join("\n"),
    },
    {
      id: "open-webui",
      label: "Open WebUI",
      language: "text",
      code: [
        "Admin Panel → Settings → Connections → OpenAI API → Add connection",
        `URL:  ${base}`,
        "Key:  your Orbit app key",
        `Model: ${model} (listed from /v1/models)`,
      ].join("\n"),
    },
  ];
}
