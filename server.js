
const http = require("http");

const PORT = process.env.PORT || 3000;

const server = http.createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const pathname = new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "") || "/";

  if ((pathname === "/health" || pathname === "/") && req.method === "GET") {
    res.writeHead(200);
    return res.end(JSON.stringify({ status: "Айпери сервер работает", openaiKeyConfigured: Boolean(process.env.OPENAI_API_KEY) }));
  }

  if (req.url === "/session" && req.method === "POST") {
    try {
      const apiKey = process.env.OPENAI_API_KEY;

      if (!apiKey) {
        res.writeHead(500);
        return res.end(JSON.stringify({
          error: "Не задан ключ OpenAI на сервере"
        }));
      }

      const response = await fetch(
        "https://api.openai.com/v1/realtime/client_secrets",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            expires_after: {
              anchor: "created_at",
              seconds: 600
            },
            session: {
              type: "realtime",
              model: "gpt-realtime-2.1",
              instructions: "Тебя зовут Айпери. Ты виртуальная собеседница. Общайся естественно, внимательно слушай пользователя и отвечай голосом на русском и узбекском языках. Не перебивай без необходимости. Отвечай понятно и дружелюбно.",
              audio: {
                input: {
                  turn_detection: {
                    type: "server_vad"
                  }
                },
                output: {
                  voice: "alloy"
                }
              }
            }
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        res.writeHead(response.status);
        return res.end(JSON.stringify(data));
      }

      res.writeHead(200);
      return res.end(JSON.stringify({
        client_secret: data.value,
        expires_at: data.expires_at
      }));

    } catch (error) {
      res.writeHead(500);
      return res.end(JSON.stringify({
        error: "Ошибка сервера"
      }));
    }
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: "Страница не найдена" }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Сервер Айпери запущен на порту " + PORT);
});

