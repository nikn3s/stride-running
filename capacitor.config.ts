import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.stride.alpha",
  appName: "Stride",
  webDir: "dist",
  ios: {
    contentInset: "automatic"
  },
  android: {
    allowMixedContent: false
  }
};

export default config;
