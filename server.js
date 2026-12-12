const http = require("http");

const PORT = process.env.PORT || 3000;
const CHAT_MODEL = "gpt-5.4-mini";

// Ограничение частоты запросов к платному API.
const requestWindows = new Map();
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, data) {
  res.writeHead(status);
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;

    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Слишком большой запрос."));
        req.destroy();
        return;
      }
      raw += chunk.toString("utf8");
    });

    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch {
        reject(new Error("Некорректный JSON."));
      }
    });

    req.on("error", reject);
  });
}

function isRateLimited(ip) {
  const now = Date.now();
  let entry = requestWindows.get(ip);

  if (!entry || now - entry.startedAt >= RATE_WINDOW_MS) {
    entry = { startedAt: now, count: 0 };
  }

  entry.count += 1;
  requestWindows.set(ip, entry);

  // Периодически удаляем старые записи.
  if (requestWindows.size > 1000) {
    for (const [key, value] of requestWindows) {
      if (now - value.startedAt >= RATE_WINDOW_MS) {
        requestWindows.delete(key);
      }
    }
  }

  return entry.count > RATE_LIMIT;
}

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
    return sendJson(res, 200, {
      status: "Айпери сервер работает",
      openaiKeyConfigured: Boolean(process.env.OPENAI_API_KEY)
    });
  }

  if (pathname === "/chat" && req.method === "POST") {
    const apiKey = process.env.OPENAI_API_KEY;

    if (!apiKey) {
      return sendJson(res, 500, {
        error: "Не задан ключ OpenAI на сервере."
      });
    }

    const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim()
      || req.socket.remoteAddress
      || "unknown";

    if (isRateLimited(ip)) {
      return sendJson(res, 429, {
        error: "Слишком много сообщений. Подождите немного и попробуйте снова."
      });
    }

    try {
      const body = await readJsonBody(req);

      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        return sendJson(res, 400, {
          error: "В запросе отсутствует история сообщений."
        });
      }

      if (body.messages.length > 40) {
        return sendJson(res, 400, {
          error: "Слишком длинная история переписки."
        });
      }

      const messages = [];

      for (const item of body.messages) {
        const role = item?.role;
        const content = item?.content;

        if (!["system", "user", "assistant"].includes(role)
            || typeof content !== "string"
            || content.length > 12000) {
          return sendJson(res, 400, {
            error: "Некорректное сообщение в запросе."
          });
        }

        messages.push({ role, content });
      }

      const response = await fetch(
        "https://api.openai.com/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: CHAT_MODEL,
            messages
          }),
          signal: AbortSignal.timeout(60000)
        }
      );

      const data = await response.json();

      if (!response.ok) {
        console.error("OpenAI chat error:", response.status, data);
        return sendJson(res, response.status, {
          error: data?.error?.message || "OpenAI не смог обработать сообщение."
        });
      }

      const answer = data?.choices?.[0]?.message?.content;

      if (typeof answer !== "string" || !answer.trim()) {
        return sendJson(res, 502, {
          error: "Модель вернула пустой ответ."
        });
      }

      return sendJson(res, 200, {
        choices: [{
          message: {
            role: "assistant",
            content: answer.trim()
          }
        }]
      });
    } catch (error) {
      console.error("Chat route error:", error.message);
      return sendJson(res, 500, {
        error: error.message || "Ошибка обработки сообщения."
      });
    }
  }

  if (pathname === "/session" && req.method === "POST") {
    try {
      const apiKey = process.env.OPENAI_API_KEY;

      if (!apiKey) {
        return sendJson(res, 500, {
          error: "Не задан ключ OpenAI на сервере"
        });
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
        return sendJson(res, response.status, data);
      }

      return sendJson(res, 200, {
        client_secret: data.value,
        expires_at: data.expires_at
      });
    } catch (error) {
      console.error("Realtime session error:", error.message);
      return sendJson(res, 500, {
        error: "Ошибка сервера"
      });
    }
  }

  return sendJson(res, 404, { error: "Страница не найдена" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Сервер Айпери запущен на порту " + PORT);
});
