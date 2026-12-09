export interface WebEnvConfig {
  apiBaseUrl: string;
  appTitle: string;
}

export function getWebEnvConfig(): WebEnvConfig {
  const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  const appTitle =
    (import.meta.env.VITE_APP_TITLE as string | undefined) ?? 'FleetPulse Dispatch AI';

  return {
    apiBaseUrl: apiBaseUrl.replace(/\/$/, ''),
    appTitle,
  };
}
