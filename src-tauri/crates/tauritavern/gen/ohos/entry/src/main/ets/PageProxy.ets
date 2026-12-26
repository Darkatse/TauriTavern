import { webview } from '@kit.ArkWeb';
import { NativePlugin } from './tauri-plugins/NativePlugin';

interface ProxyRules {
  server: string;
  bypass: string[];
}

interface SetProxyArgs {
  proxy: ProxyRules | null;
}

export class PageProxy implements NativePlugin {
  async invoke(command: string, payload: string): Promise<string> {
    if (command !== 'setProxy') throw new Error(`Unknown page proxy command: ${command}`);
    const proxy = (JSON.parse(payload) as SetProxyArgs).proxy;
    await new Promise<void>((resolve: () => void): void => {
      if (proxy === null) {
        webview.ProxyController.removeProxyOverride(resolve);
        return;
      }
      const config = new webview.ProxyConfig();
      config.insertProxyRule(proxy.server);
      for (const rule of proxy.bypass) config.insertBypassRule(rule);
      webview.ProxyController.applyProxyOverride(config, resolve);
    });
    return 'null';
  }

  close(): void {}
}
