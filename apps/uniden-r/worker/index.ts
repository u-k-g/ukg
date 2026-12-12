interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetsFetcher;
}

const ALLOWED_SLUGS = new Set(["R1", "R3", "R4", "R4W", "R7", "R8", "R8W"]);
const FILE_RE = /^(R1|R3|R4|R4W|R7|R8|R8W)_(\d{8})\.zip$/;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function handleLatest(url: URL): Promise<Response> {
  const model = (url.searchParams.get("model") ?? "").toUpperCase();
  if (!ALLOWED_SLUGS.has(model)) {
    return jsonResponse({ error: `Unsupported model slug: ${model}` }, 400);
  }

  const upstreamUrl = `https://www.uniden.info/download/index.cfm?s=${encodeURIComponent(model)}`;
  const res = await fetch(upstreamUrl, {
    headers: { "user-agent": "Uniden-R-Series-WebTool/1.0" },
  });
  if (!res.ok) {
    return jsonResponse({ error: `Uniden returned HTTP ${res.status}` }, 502);
  }

  const html = await res.text();
  const marker = `./files/${model}_`;
  const idx = html.indexOf(marker);
  if (idx < 0) {
    return jsonResponse({ error: `No release zip found for ${model}` }, 404);
  }

  const suffix = html.slice(idx + marker.length, idx + marker.length + 12);
  const filename = `${model}_${suffix}`;
  const match = FILE_RE.exec(filename);
  if (!match) {
    return jsonResponse({ error: `Unexpected filename format: ${filename}` }, 502);
  }

  return jsonResponse({
    model,
    filename,
    date: match[2],
    downloadUrl: `/api/uniden/file/${filename}`,
  });
}

async function handleFile(filename: string): Promise<Response> {
  if (!FILE_RE.test(filename)) {
    return jsonResponse({ error: "Invalid firmware filename" }, 400);
  }
  const upstreamUrl = `https://www.uniden.info/download/files/${filename}`;
  const res = await fetch(upstreamUrl, {
    headers: { "user-agent": "Uniden-R-Series-WebTool/1.0" },
  });
  if (!res.ok || !res.body) {
    return jsonResponse({ error: `Uniden download failed (HTTP ${res.status})` }, 502);
  }
  return new Response(res.body, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "public, max-age=3600",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/uniden/latest") {
      return handleLatest(url);
    }
    if (request.method === "GET" && url.pathname.startsWith("/api/uniden/file/")) {
      const filename = url.pathname.slice("/api/uniden/file/".length);
      return handleFile(filename);
    }
    return env.ASSETS.fetch(request);
  },
};
