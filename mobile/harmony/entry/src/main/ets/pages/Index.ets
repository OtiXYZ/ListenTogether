/*
 * Copyright (c) 2026 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { url, util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import {
  BridgeEnvelope, BridgeRequest, getMusicCookie, NETEASE_URL, parseRequest, sealGrant, SITE_ORIGIN, SITE_PATH
} from '../bridge/NetEaseBridge';

const SITE_URL: string = SITE_ORIGIN + SITE_PATH;
const PROVIDER_HOSTS: Set<string> = new Set(['music.163.com', 'st.music.163.com']);
const EXTERNAL_HOSTS: Set<string> = new Set([
  'music.163.com', 'st.music.163.com', 'y.qq.com', 'ssl.ptlogin2.qq.com', 'graph.qq.com',
  'c.dun.163.com', 'ac.dun.163.com'
]);

interface ReplyError {
  code: string;
}

interface BridgeReply {
  requestId: string;
  envelope?: BridgeEnvelope;
  error?: ReplyError;
}

function isSitePage(candidate: string): boolean {
  try {
    const parsed = new url.URL(candidate);
    return parsed.origin === SITE_ORIGIN && !parsed.username && !parsed.password &&
      (parsed.pathname === '/music' || parsed.pathname.startsWith(SITE_PATH));
  } catch (_) {
    return false;
  }
}

function isProviderPage(candidate: string): boolean {
  try {
    const parsed = new url.URL(candidate);
    return parsed.protocol === 'https:' && PROVIDER_HOSTS.has(parsed.hostname) && !parsed.port &&
      !parsed.username && !parsed.password;
  } catch (_) {
    return false;
  }
}

function externalLink(candidate: string): string {
  if (candidate.length > 4096) {
    return '';
  }
  try {
    const parsed = new url.URL(candidate);
    if (parsed.protocol === 'https:' && EXTERNAL_HOSTS.has(parsed.hostname) && !parsed.port &&
      !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch (_) {
    // Ignore malformed and non-provider links.
  }
  return '';
}

@Entry
@Component
struct Index {
  private site: webview.WebviewController = new webview.WebviewController();
  private provider: webview.WebviewController = new webview.WebviewController();
  private port: webview.WebMessagePort | null = null;
  private documentVersion: number = 0;
  private attaching: boolean = false;
  private consent: BridgeRequest | null = null;
  private consentTimer: number = -1;
  private usedFlows: Map<string, number> = new Map<string, number>();
  @State siteFailed: boolean = false;
  @State providerMounted: boolean = false;
  @State showProvider: boolean = false;
  @State showConsent: boolean = false;
  @State sealing: boolean = false;

  aboutToDisappear(): void {
    this.closeBridge();
  }

  onBackPress(): boolean {
    if (this.showConsent) {
      this.finishConsent('CANCELLED');
      return true;
    }
    if (this.showProvider) {
      this.showProvider = false;
      return true;
    }
    try {
      if (this.site.accessBackward()) {
        this.site.backward();
        return true;
      }
    } catch (_) {
      // The system can finish the page when the Web controller is detached.
    }
    return false;
  }

  private readAsset(name: string): string {
    const context = this.getUIContext().getHostContext();
    if (!context) {
      throw new Error('Missing app resources');
    }
    const data: Uint8Array = context.resourceManager.getRawFileContentSync(name);
    return util.TextDecoder.create('utf-8').decodeToString(data);
  }

  private hasTrustedDocument(): boolean {
    try {
      return isSitePage(this.site.getUrl());
    } catch (_) {
      return false;
    }
  }

  private async openProviderLink(candidate: string): Promise<void> {
    const destination: string = externalLink(candidate);
    if (!destination || this.showProvider || !this.hasTrustedDocument()) {
      return;
    }
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await context.openLink(destination, { appLinkingOnly: false });
    } catch (_) {
      // The link remains outside the app if no system handler can open it.
    }
  }

  private closeBridge(): void {
    this.documentVersion++;
    this.attaching = false;
    this.finishConsent('CANCELLED');
    try {
      this.port?.close();
    } catch (_) {
      // The native web engine may have closed this port already.
    }
    this.port = null;
  }

  private async attachBridge(pageUrl: string): Promise<void> {
    if (!isSitePage(pageUrl) || this.port || this.attaching) {
      return;
    }
    this.attaching = true;
    const version: number = this.documentVersion;
    try {
      const token = await cryptoFramework.createRandom().generateRandom(16);
      const marker: string = 'tongpin-native:' + new util.Base64Helper().encodeToStringSync(token.data);
      const adapter: string = this.readAsset('bridge-port.js')
        .replace('__TONGPIN_PORT_EVENT__', JSON.stringify(marker))
        .replace('__TONGPIN_SHARED_ADAPTER__', () => this.readAsset('netease-bridge.js'));
      if (version !== this.documentVersion || !this.hasTrustedDocument()) {
        return;
      }
      await this.site.runJavaScript(adapter);
      if (version !== this.documentVersion || !this.hasTrustedDocument()) {
        return;
      }
      const ports: webview.WebMessagePort[] = this.site.createWebMessagePorts();
      const nativePort: webview.WebMessagePort = ports[0];
      this.port = nativePort;
      nativePort.onMessageEvent((event) => {
        if (this.port === nativePort && version === this.documentVersion && typeof event === 'string') {
          this.receiveRequest(event);
        }
      });
      this.site.postMessage(marker, [ports[1]], SITE_ORIGIN);
    } catch (_) {
      if (version === this.documentVersion) {
        this.closeBridge();
      }
    } finally {
      if (version === this.documentVersion) {
        this.attaching = false;
      }
    }
  }

  private reply(request: BridgeRequest, error: string, envelope?: BridgeEnvelope): void {
    try {
      if (!this.port || !this.hasTrustedDocument()) {
        return;
      }
      const message: BridgeReply = envelope
        ? { requestId: request.requestId, envelope: envelope }
        : { requestId: request.requestId, error: { code: error } };
      this.port.postMessageEvent(JSON.stringify(message));
    } catch (_) {
      // Navigation can dispose the port between validation and the send.
    }
  }

  private receiveRequest(message: string): void {
    const now: number = Date.now();
    const request: BridgeRequest | null = parseRequest(message, now);
    if (!request || !this.hasTrustedDocument()) {
      return;
    }
    if (this.consent || this.showProvider) {
      this.reply(request, 'BUSY');
      return;
    }
    if (!this.providerMounted) {
      this.reply(request, 'COOKIE_MISSING');
      return;
    }
    this.usedFlows.forEach((expires, flowId) => {
      if (expires <= now) {
        this.usedFlows.delete(flowId);
      }
    });
    if (this.usedFlows.has(request.flowId) || this.usedFlows.size >= 16) {
      this.reply(request, 'BUSY');
      return;
    }
    this.usedFlows.set(request.flowId, request.expiresAt);
    this.consent = request;
    this.showConsent = true;
    this.consentTimer = setTimeout(() => this.finishConsent('EXPIRED'), request.expiresAt - now);
  }

  private finishConsent(error: string, envelope?: BridgeEnvelope): void {
    const request: BridgeRequest | null = this.consent;
    this.consent = null;
    this.showConsent = false;
    this.sealing = false;
    if (this.consentTimer !== -1) {
      clearTimeout(this.consentTimer);
      this.consentTimer = -1;
    }
    if (request) {
      this.reply(request, error, envelope);
    }
  }

  private async confirmConnection(): Promise<void> {
    const request: BridgeRequest | null = this.consent;
    if (!request || this.sealing) {
      return;
    }
    if (request.expiresAt <= Date.now()) {
      this.finishConsent('EXPIRED');
      return;
    }
    this.sealing = true;
    try {
      let cookie: string = '';
      try {
        // Read only the app-owned private store and the fixed provider URL.
        cookie = getMusicCookie(await webview.WebCookieManager.fetchCookie(NETEASE_URL, true));
      } catch (_) {
        // An empty or uninitialized provider session is treated as signed out.
      }
      if (this.consent !== request) {
        return;
      }
      if (!cookie) {
        this.finishConsent('COOKIE_MISSING');
        return;
      }
      const envelope: BridgeEnvelope = await sealGrant(request, cookie);
      if (this.consent === request) {
        if (request.expiresAt <= Date.now()) {
          this.finishConsent('EXPIRED');
        } else {
          this.finishConsent('', envelope);
        }
      }
    } catch (_) {
      if (this.consent === request) {
        this.finishConsent('UNAVAILABLE');
      }
    }
  }

  @Builder
  SitePane() {
    Column() {
      Row() {
        Image($r('app.media.tongpin_mark'))
          .width(26).height(26).margin({ right: 4 })
          .fillColor(Color.White)
          .accessibilityLevel('no')
        Text('同频').fontColor(Color.White).fontSize(15).fontWeight(FontWeight.Medium)
        Blank()
        Button('网易云官网登录', { type: ButtonType.Normal })
          .fontSize(12)
          .height(34)
          .borderRadius(9)
          .backgroundColor('#343447')
          .onClick(() => {
            this.providerMounted = true;
            this.showProvider = true;
          })
      }
      .height(48)
      .width('100%')
      .padding({ left: 16, right: 12 })
      .backgroundColor('#1d1d2a')

      Stack({ alignContent: Alignment.Center }) {
        Web({ src: SITE_URL, controller: this.site })
          .width('100%')
          .height('100%')
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(false)
          .mixedMode(MixedMode.None)
          .multiWindowAccess(true)
          .mediaPlayGestureAccess(true)
          .onPermissionRequest((event) => event.request.deny())
          .onWindowNew((event) => {
            event.handler.setWebController(null);
            if (event.isUserTrigger) {
              void this.openProviderLink(event.targetUrl);
            }
          })
          .onLoadIntercept((event) => {
            const request: WebResourceRequest = event.data;
            const destination: string = request.getRequestUrl();
            if (!request.isMainFrame() || isSitePage(destination)) {
              return false;
            }
            if (request.isRequestGesture() && !request.isRedirect() && request.getRequestMethod() === 'GET') {
              void this.openProviderLink(destination);
            }
            return true;
          })
          .onPageBegin(() => {
            this.closeBridge();
            this.siteFailed = false;
          })
          .onPageEnd((event) => { void this.attachBridge(event.url); })
          .onErrorReceive((event) => {
            if (event.request.isMainFrame()) {
              this.siteFailed = true;
            }
          })

        if (this.siteFailed) {
          Column({ space: 16 }) {
            Text('暂时无法连接同频').fontSize(20).fontWeight(FontWeight.Medium)
            Button('重新加载').onClick(() => {
              try {
                this.site.loadUrl(SITE_URL);
              } catch (_) {
                this.siteFailed = true;
              }
            })
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .backgroundColor($r('sys.color.ohos_id_color_background'))
        }
      }
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .visibility(this.showProvider ? Visibility.Hidden : Visibility.Visible)
  }

  @Builder
  ProviderPane() {
    Column() {
      Row() {
        Text('网易云音乐官网').fontColor(Color.White).fontSize(15).fontWeight(FontWeight.Medium)
        Blank()
        Button('返回同频', { type: ButtonType.Normal })
          .fontSize(12)
          .height(34)
          .borderRadius(9)
          .backgroundColor('#343447')
          .onClick(() => { this.showProvider = false; })
      }
      .height(48)
      .width('100%')
      .padding({ left: 16, right: 12 })
      .backgroundColor('#1d1d2a')
      Text('在官网完成登录后，返回同频，在音乐账号里选择「连接官网登录」。')
        .width('100%')
        .padding(10)
        .fontSize(12)
        .backgroundColor('#f0edf8')
        .fontColor('#262333')
      Web({ src: NETEASE_URL, controller: this.provider, incognitoMode: true })
        .width('100%')
        .layoutWeight(1)
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(false)
        .mixedMode(MixedMode.None)
        .multiWindowAccess(false)
        .onPermissionRequest((event) => event.request.deny())
        .onLoadIntercept((event) => event.data.isMainFrame() && !isProviderPage(event.data.getRequestUrl()))
        .onOverrideUrlLoading((request) => request.isMainFrame() && !isProviderPage(request.getRequestUrl()))
    }
    .width('100%')
    .height('100%')
    .visibility(this.showProvider ? Visibility.Visible : Visibility.Hidden)
  }

  @Builder
  ConsentPane() {
    Column({ space: 16 }) {
      Text('连接网易云音乐').fontSize(20).fontWeight(FontWeight.Medium)
      Text('允许同频读取本 App 内网易云官网的登录状态？授权信息会加密发往 otisuki.xyz，只关联到当前同频会话。')
        .fontSize(15)
        .lineHeight(22)
      Row({ space: 12 }) {
        Button('取消').onClick(() => this.finishConsent('CANCELLED'))
        Button(this.sealing ? '正在连接…' : '确认连接')
          .enabled(!this.sealing)
          .onClick(() => { void this.confirmConnection(); })
      }
    }
    .width('88%')
    .padding(22)
    .borderRadius(16)
    .backgroundColor($r('sys.color.ohos_id_color_background'))
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      this.SitePane()
      if (this.providerMounted) {
        this.ProviderPane()
      }
      if (this.showConsent) {
        Stack({ alignContent: Alignment.Center }) {
          this.ConsentPane()
        }
        .width('100%')
        .height('100%')
        .backgroundColor('#99000000')
        .onClick(() => {})
      }
    }
    .width('100%')
    .height('100%')
  }
}
