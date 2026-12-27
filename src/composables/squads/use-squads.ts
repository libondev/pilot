import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import type { Ref } from 'vue'
import { electronApi as api } from '../../ipc/electron-api.js'
import { useWorkspaceResourceList } from '../settings/use-workspace-resource-list.js'

export const useSquads = (workspaces: Ref<SettingsWorkspace[]>, enabled?: Ref<boolean>) =>
  useWorkspaceResourceList<SquadRow>(api?.squads.list, api?.squads.onChange, workspaces, enabled)
