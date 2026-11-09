import { SERVER_PUBLIC_KEY_SPKI, KEY_ID, EXTENSION_ID } from './config.js';
import { createBridgeController } from './bridge-core.js';

const controller = createBridgeController({ chrome, config: { SERVER_PUBLIC_KEY_SPKI, KEY_ID, EXTENSION_ID } });
chrome.runtime.onMessageExternal.addListener(controller.onExternal);
chrome.runtime.onMessage.addListener(controller.onInternal);
chrome.windows.onRemoved.addListener(controller.onWindowRemoved);
chrome.tabs.onRemoved.addListener(controller.onTabRemoved);
chrome.tabs.onUpdated.addListener(controller.onTabUpdated);
chrome.permissions.onAdded.addListener(controller.onPermissionsAdded);
