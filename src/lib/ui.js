import { useAppStore } from './store.js'

// Drop-in replacements for window.alert()/confirm() that render as the app's own UI (ToastHost /
// ConfirmDialogHost in App.jsx) instead of a native browser-chrome dialog. Plain functions, not
// hooks, so they can be called from event handlers and async flows exactly like alert()/confirm()
// were -- components don't need to be restructured to use them.
export function toast(message, type = 'error') {
  useAppStore.getState().pushToast(message, type)
}

export function showConfirm(message, opts = {}) {
  return useAppStore.getState().requestConfirm({ message, ...opts })
}
