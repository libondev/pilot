import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { Ref } from 'vue'
import { electronApi as api } from '../../ipc/electron-api.js'
import { useWorkspaceResourceList } from '../settings/use-workspace-resource-list.js'

/** The agents a set of workspaces can see: its own `.agents/agents`, then the user's, then the build's. */
export const useAgents = (workspaces: Ref<SettingsWorkspace[]>, enabled?: Ref<boolean>) =>
  useWorkspaceResourceList<AgentRow>(api?.agents.list, api?.agents.onChange, workspaces, enabled)
