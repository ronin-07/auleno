export const aulenoBrand = {
  name: 'Auleno',
  version: process.env.NEXT_PUBLIC_DESKTOP_VERSION || '0.9.0-alpha.1',
  title: 'Auleno | Personal academic workspace',
  tagline: 'A calm space for focused learning.',
  secondaryTagline: 'Plan with clarity. Learn with purpose.',
  description: 'Auleno brings courses, study activities, academic resources, focus sessions and exam preparation together in one workspace.',
  themeColor: { dark: '#161d19', light: '#f7f6f2' },
} as const;
