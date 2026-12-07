import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT || 3000);
const host = "127.0.0.1";
const runway = "https://api.dev.runwayml.com";
const version = "2024-11-06";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function sendJson(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 8_000_000) throw new Error("Request is too large. Keep reference images under 5 MB.");
  }
  return JSON.parse(body || "{}");
}

async function proxyRunway(path, method, apiKey, body) {
  const response = await fetch(`${runway}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "X-Runway-Version": version,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error?.message || data.message || data.detail || `Runway returned HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${host}:${port}`);

  if (request.method === "POST" && url.pathname === "/api/generate") {
    try {
      const { apiKey, prompt, image, ratio, duration, seed } = await readJson(request);
      if (typeof apiKey !== "string" || !apiKey.trim()) return sendJson(response, 400, { error: "Enter your Runway API key." });
      if (typeof prompt !== "string" || !prompt.trim()) return sendJson(response, 400, { error: "Describe the video you want to create." });
      if (prompt.length > 1000) return sendJson(response, 400, { error: "The combined prompt must be 1,000 characters or fewer." });
      if (!["1280:720", "720:1280"].includes(ratio)) return sendJson(response, 400, { error: "Choose a supported aspect ratio." });
      if (!Number.isInteger(duration) || duration < 2 || duration > 10) return sendJson(response, 400, { error: "Duration must be between 2 and 10 seconds." });
      if (seed !== null && seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > 4_294_967_295)) {
        return sendJson(response, 400, { error: "Seed must be a whole number from 0 to 4,294,967,295." });
      }
      if (image && (typeof image !== "string" || !/^data:image\/(png|jpe?g|webp);base64,/i.test(image) || image.length > 5_000_000)) {
        return sendJson(response, 400, { error: "Use a PNG, JPEG, or WebP reference image under 5 MB." });
      }

      const payload = { model: "gen4.5", promptText: prompt.trim(), ratio, duration };
      if (seed !== null && seed !== undefined) payload.seed = seed;
      if (image) payload.promptImage = image;
      const endpoint = image ? "/v1/image_to_video" : "/v1/text_to_video";
      const task = await proxyRunway(endpoint, "POST", apiKey.trim(), payload);
      return sendJson(response, 200, task);
    } catch (error) {
      return sendJson(response, error.status || 400, { error: error.message || "Could not start generation." });
    }
  }

  if (request.method === "GET" && url.pathname.startsWith("/api/tasks/")) {
    try {
      const apiKey = request.headers["x-runway-api-key"];
      if (typeof apiKey !== "string" || !apiKey.trim()) return sendJson(response, 400, { error: "API key is missing." });
      const taskId = url.pathname.slice("/api/tasks/".length);
      if (!/^[\w-]+$/.test(taskId)) return sendJson(response, 400, { error: "Invalid task ID." });
      const task = await proxyRunway(`/v1/tasks/${encodeURIComponent(taskId)}`, "GET", apiKey.trim());
      return sendJson(response, 200, task);
    } catch (error) {
      return sendJson(response, error.status || 502, { error: error.message || "Could not check task status." });
    }
  }

  if (request.method !== "GET") return sendJson(response, 404, { error: "Not found." });

  const requested = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
  const safePath = normalize(requested).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, "");
  if (safePath.includes("..")) return sendJson(response, 403, { error: "Forbidden." });
  try {
    const content = await readFile(join(root, safePath));
    response.writeHead(200, { "Content-Type": mimeTypes[extname(safePath)] || "application/octet-stream", "X-Content-Type-Options": "nosniff" });
    response.end(content);
  } catch {
    sendJson(response, 404, { error: "Not found." });
  }
});

server.listen(port, host, () => {
  console.log(`Local video studio ready at http://${host}:${port}`);
  console.log("Keep this terminal open while using the studio. Press Ctrl+C to stop.");
});
