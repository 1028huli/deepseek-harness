/** Shared configuration for the placement of the plugin management entry. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Options synced from the Host to the plugin navigation. */
export interface PluginNavigationConfig {
  /** Use the sidebar as the sole link to the plugin management page. */
  dedicatedNavigation: Volatile<boolean>
}
