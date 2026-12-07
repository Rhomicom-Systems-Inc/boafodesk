import type {
  Command,
  FileHandler,
  RendererModule,
  RendererRegistry,
  SettingDefinition,
  SidebarView,
  TabKind,
  TranslationResources,
  WorkbenchServices,
} from '@kentedesk/contracts';

/** Collects what each package contributes on the renderer side. */
export class RendererRegistryImpl implements RendererRegistry {
  readonly tabKinds = new Map<string, TabKind<unknown>>();
  readonly commands = new Map<string, Command>();
  readonly settings = new Map<string, SettingDefinition>();
  readonly fileHandlers: FileHandler[] = [];
  readonly sidebarViews = new Map<string, SidebarView>();
  readonly translations: Array<{
    namespace: string;
    language: string;
    resources: TranslationResources;
  }> = [];

  registerTabKind<State>(kind: TabKind<State>): void {
    if (this.tabKinds.has(kind.id)) throw new Error(`Duplicate tab kind: ${kind.id}`);
    this.tabKinds.set(kind.id, kind as TabKind<unknown>);
  }

  registerCommand(command: Command): void {
    if (this.commands.has(command.id)) throw new Error(`Duplicate command: ${command.id}`);
    this.commands.set(command.id, command);
  }

  registerSetting<T>(setting: SettingDefinition<T>): void {
    if (this.settings.has(setting.key)) throw new Error(`Duplicate setting: ${setting.key}`);
    this.settings.set(setting.key, setting as SettingDefinition);
  }

  registerTranslations(namespace: string, language: string, resources: TranslationResources): void {
    this.translations.push({ namespace, language, resources });
  }

  registerFileHandler(handler: FileHandler): void {
    this.fileHandlers.push(handler);
  }

  registerSidebarView(view: SidebarView): void {
    if (this.sidebarViews.has(view.id)) throw new Error(`Duplicate sidebar view: ${view.id}`);
    this.sidebarViews.set(view.id, view);
  }

  readonly activations: Array<(services: WorkbenchServices) => (() => void) | void> = [];

  registerAll(modules: readonly RendererModule[]): void {
    for (const mod of modules) {
      mod.register(this);
      if (mod.activate) this.activations.push(mod.activate.bind(mod));
    }
  }
}
