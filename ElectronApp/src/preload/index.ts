import { version } from "../../package.json";

window.addEventListener("DOMContentLoaded", async () => {
  const style = document.createElement("style");
  style.textContent = `
body > div#app::after {
  content: '';
  z-index: 99;
  position: fixed;
  inset: 0;
  backdrop-filter: blur(4px);
  background-color: rgba(0, 0, 0, .3);
}
body > div#app::before {
  content: '天翼云电脑续命工具\\A 加载中...';
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 999;
  transform: translate(-50%, -50%);
  font-size: 1em;
  text-align: center;
  line-height: 1.5;
  display: block;
  padding: 1em 1.5em;
  background: #fff;
  border-radius: 0.6em;
  white-space: pre-wrap;
}
main#CTYunPCKeepAlive + div#app::after {
  content: none;
}
main#CTYunPCKeepAlive + div#app::before {
  content: none;
}
  `;
  (document.head || document.documentElement).appendChild(style);

  const loadScript = async (url: string) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`脚本下载失败：${new URL(url).origin} HTTP ${response.status}`);
    const code = await response.text();
    if (!code.trim().startsWith("// ==UserScript==")) {
      throw new Error(`脚本内容校验失败：${new URL(url).origin}`);
    }
    return code;
  };
  try {
    const code = await loadScript("http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js")
      .catch(() => {
        return Promise.any(
          [
            "https://proxyd.picpi.top",
            "https://github.404.vin",
            "https://gh.llkk.cc",
            "https://edgeone.gh-proxy.org",
            "https://cdn.gh-proxy.org",
            "https://hk.gh-proxy.org",
            "https://gh-proxy.org",
          ].map((proxy) =>
            loadScript(
              proxy +
                "/https://github.com/4x25/CTYunPCKeepAlive/raw/refs/heads/dist/user-script.user.js?_=" +
                Date.now(),
            ),
          ),
        );
      });

    const script = document.createElement("script");
    script.textContent = `;window.CTYunPCKeepAliveAppVersion = '${version}';`;
    script.textContent += code;
    (document.head || document.documentElement).appendChild(script);
  } catch (error) {
    style.textContent += `
body > div#app::before {
  content: ${JSON.stringify(`天翼云电脑续命工具\n加载失败！\n\n${error instanceof Error ? error.message : String(error)}`).replace(/\\n/g, "\\A ")};
}
    `;
  }
});
