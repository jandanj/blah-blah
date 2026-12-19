import type { CapacitorConfig } from '@capacitor/cli';

/**
 * 扩音版技术验证壳（feat/megaphone）
 *
 * 只用于验证 iOS 原生扬声器路由，不承载 RC 的 Web 产品页。
 * 验证页源码在 native-app/，构建产物在 native-dist/。
 * 后续正式接入时把 webDir 改回 'dist'（RC 的 Vite 产物）即可。
 */
const config: CapacitorConfig = {
  appId: 'com.babavoice.megaphone',
  appName: 'Baba Megaphone',
  webDir: 'native-dist',
};

export default config;
