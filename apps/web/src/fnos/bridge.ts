import TrimApp from '@trimjs/web-app';

export const trimApp = new TrimApp();

export async function pickAuthorizedDirectory(): Promise<string> {
  await trimApp.ready();
  const result = await trimApp.pickUserFile({
    directory: true,
    title: '选择授权目录',
    okText: '确认授权',
    sidebarGroup: ['myFiles', 'otherShare', 'external', 'favorites'],
  });
  if (!result || result.code !== 0 || !result.data?.[0]) {
    throw new Error(result?.msg || '未选择授权目录');
  }
  return result.data[0];
}

export async function authorizeFile(path: string): Promise<void> {
  await trimApp.ready();
  const result = await trimApp.authorizeUserFile(path);
  if (result && result.code !== 0) {
    throw new Error(result.msg || '文件授权失败');
  }
}

export async function openFileManager(path: string): Promise<void> {
  await trimApp.ready();
  await trimApp.openFileManager(path);
}

export async function syncHostState(_dirty: boolean) {
  try {
    await trimApp.ready();
    // Unsaved changes are handled by our in-app close dialog, not a second
    // native exit prompt. The parameter remains for callers and host versions.
    await trimApp.setExitPageTips(undefined);
  } catch {
    // Standalone web and unsupported hosts keep their own local state.
  }
}

export async function closeHostApp(): Promise<void> {
  await trimApp.ready();
  await trimApp.close();
}

export async function refreshHostToken(): Promise<void> {
  await trimApp.ready();
  await trimApp.refreshToken();
}

export async function getHostTheme(): Promise<'light' | 'dark' | undefined> {
  try {
    await trimApp.ready();
    const config = await trimApp.getPlatformConfig();
    return config.theme;
  } catch {
    return undefined;
  }
}
