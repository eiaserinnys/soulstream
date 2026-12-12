import type { McpConfig } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { translate } from '../../../i18n/appI18n';
import { readAdminFailure } from '../adminSettingsFailure';
import { useAdminSetting } from '../useAdminSetting';

/** 서버가 확정한 MCP 설정 하나. 편집 초안은 화면마다 따로 두므로 여기서는 읽기만 한다. */
export function useMcpConfig(serverUrl: string, visible: boolean) {
  return useAdminSetting<McpConfig, null>({
    serverUrl,
    active: visible,
    read: async api => {
      const config = await api.getMcpConfig();
      if (!Array.isArray(config.managed_nodes)) throw new Error('invalid MCP config');
      return config;
    },
    toDraft: () => null,
    describeLoadError: cause => translate(readAdminFailure(cause).status === 403 ? 'mcp:adminOnly' : 'mcp:loadFailed'),
  });
}

export type McpConfigSetting = ReturnType<typeof useMcpConfig>;
