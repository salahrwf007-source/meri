export interface AndroidPermissionItem {
  name: string;
  label: string;
}

export interface AndroidPermissionGroup {
  id: string;
  label: string;
  description: string;
  defaultSelected?: boolean;
  permissions: AndroidPermissionItem[];
}

export const DEFAULT_ANDROID_PERMISSIONS = ['android.permission.INTERNET'] as const;

export const ANDROID_PERMISSION_GROUPS: AndroidPermissionGroup[] = [
  {
    id: 'internet',
    label: 'Internet (Basic)',
    description: 'Allows the app to open network sockets and load online resources.',
    defaultSelected: true,
    permissions: [
      {
        name: 'android.permission.INTERNET',
        label: 'Full network access',
      },
    ],
  },
  {
    id: 'notifications',
    label: 'Notifications',
    description: 'Required on Android 13+ (API 33+) to display push & local notifications.',
    permissions: [
      {
        name: 'android.permission.POST_NOTIFICATIONS',
        label: 'Post notifications',
      },
    ],
  },
  {
    id: 'location',
    label: 'Location',
    description: 'GPS precise location and network-based approximate location access.',
    permissions: [
      {
        name: 'android.permission.ACCESS_FINE_LOCATION',
        label: 'Precise GPS location',
      },
      {
        name: 'android.permission.ACCESS_COARSE_LOCATION',
        label: 'Approximate network location',
      },
    ],
  },
  {
    id: 'camera',
    label: 'Camera',
    description: 'Access device camera for capturing photos, video, or scanning QR codes.',
    permissions: [
      {
        name: 'android.permission.CAMERA',
        label: 'Take pictures and videos',
      },
    ],
  },
  {
    id: 'microphone',
    label: 'Microphone',
    description: 'Record audio from the device microphone for voice or media input.',
    permissions: [
      {
        name: 'android.permission.RECORD_AUDIO',
        label: 'Record audio',
      },
    ],
  },
  {
    id: 'contacts',
    label: 'Contacts',
    description: 'Read and modify contacts stored on the user device.',
    permissions: [
      {
        name: 'android.permission.READ_CONTACTS',
        label: 'Read contacts',
      },
      {
        name: 'android.permission.WRITE_CONTACTS',
        label: 'Write contacts',
      },
    ],
  },
  {
    id: 'storage-media',
    label: 'Storage / Media',
    description: 'Access photos, videos, and external files across Android versions.',
    permissions: [
      {
        name: 'android.permission.READ_MEDIA_IMAGES',
        label: 'Read media images (Android 13+)',
      },
      {
        name: 'android.permission.READ_MEDIA_VIDEO',
        label: 'Read media video (Android 13+)',
      },
      {
        name: 'android.permission.READ_EXTERNAL_STORAGE',
        label: 'Read external storage (Android <= 12)',
      },
    ],
  },
];

const ANDROID_PERMISSION_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+$/;

export function isValidAndroidPermissionName(value: string): boolean {
  return ANDROID_PERMISSION_PATTERN.test(value.trim());
}

export function parseCustomAndroidPermissions(raw?: string): {
  valid: string[];
  invalid: string[];
} {
  const tokens = (raw ?? '')
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const valid: string[] = [];
  const invalid: string[] = [];
  const seenValid = new Set<string>();
  const seenInvalid = new Set<string>();

  for (const token of tokens) {
    if (isValidAndroidPermissionName(token)) {
      if (!seenValid.has(token)) {
        seenValid.add(token);
        valid.push(token);
      }
    } else if (!seenInvalid.has(token)) {
      seenInvalid.add(token);
      invalid.push(token);
    }
  }

  return { valid, invalid };
}

export function resolveEffectiveAndroidPermissions(
  permissions?: string[],
  customPermissions?: string
): string[] {
  const base = Array.isArray(permissions) ? permissions : [...DEFAULT_ANDROID_PERMISSIONS];
  const { valid: customValid } = parseCustomAndroidPermissions(customPermissions);
  const merged: string[] = [];
  const seen = new Set<string>();

  for (const item of [...base, ...customValid]) {
    const trimmed = item.trim();
    if (trimmed && isValidAndroidPermissionName(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      merged.push(trimmed);
    }
  }

  return merged;
}
