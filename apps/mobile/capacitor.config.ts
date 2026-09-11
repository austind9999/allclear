import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.austind9999.allclear',
  appName: 'Allclear',
  webDir: 'dist',
  ios: {
    contentInset: 'never',
    backgroundColor: '#161826',
    preferredContentMode: 'mobile',
  },
  android: {
    backgroundColor: '#161826',
    allowMixedContent: false,
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
    // The app calls CapacitorHttp explicitly from its native transport; the
    // global fetch patch stays off so web code paths behave identically.
    CapacitorHttp: {
      enabled: false,
    },
  },
};

export default config;
