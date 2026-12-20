export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/_headers" || url.pathname === "/_redirects") {
      return new Response(null, { status: 404 });
    }
    if (url.pathname === "/install.sh") {
      // shortcut: proxy from GitHub main so the served installer always matches the repo, upgrade to building it into dist if drift matters
      let body;
      try {
        const r = await fetch("https://raw.githubusercontent.com/heyitslumi/solstice/main/install.sh", { cf: { cacheTtlByStatus: { "200": 60, "400-599": -1 } } });
        if (r.status !== 200) throw new Error("Installer unavailable");
        body = await r.text();
        if (!body.startsWith("#!")) throw new Error("Invalid installer");
      } catch {
        return new Response("# Installer unavailable\n", {
          status: 502,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return new Response(body, {
        headers: { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "public, max-age=60", "x-content-type-options": "nosniff" },
      });
    }
    return env.ASSETS.fetch(req);
  }
};
