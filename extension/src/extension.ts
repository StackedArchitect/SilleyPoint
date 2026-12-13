import * as vscode from "vscode";
import { SilleyPointController } from "./viewProvider";

export function activate(context: vscode.ExtensionContext): void {
  const controller = new SilleyPointController(context);
  context.subscriptions.push(controller);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      SilleyPointController.viewType,
      controller,
      {
        webviewOptions: { retainContextWhenHidden: true },
      }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("silleypoint.openPanel", async () => {
      await vscode.commands.executeCommand("workbench.view.extension.silleypoint");
    }),
    vscode.commands.registerCommand("silleypoint.openAsTab", () => {
      controller.openInEditorTab();
    }),
    vscode.commands.registerCommand("silleypoint.openSchematicTab", () => {
      controller.openSchematicTab();
    }),
    vscode.commands.registerCommand("silleypoint.elaborateDesign", async () => {
      await controller.runElaborate();
    }),
    vscode.commands.registerCommand("silleypoint.runSimulation", async () => {
      await controller.runSimulation(false);
    }),
    vscode.commands.registerCommand("silleypoint.stopSimulation", () => {
      controller.stopSimulation();
    }),
    vscode.commands.registerCommand("silleypoint.openWaveform", async () => {
      await controller.openLatestWaveform();
    }),
    vscode.commands.registerCommand("silleypoint.reapplyNets", async () => {
      await controller.reapplyNetsToVaporView();
    }),
    vscode.commands.registerCommand("silleypoint.runDoctor", async () => {
      await controller.runHealthDoctor(true);
    }),
    vscode.commands.registerCommand("silleypoint.installToolchain", () => {
      controller.installToolchain();
    }),
    vscode.commands.registerCommand("silleypoint.toggleCoverageGutter", () => {
      controller.toggleCoverageGutter();
    }),
    vscode.commands.registerCommand("silleypoint.pinNetlistBaseline", () => {
      controller.pinCurrentBaseline();
    }),
    vscode.commands.registerCommand("silleypoint.runRegression", async () => {
      await controller.runRegression();
    })
  );

  let rescanTimer: NodeJS.Timeout | undefined;
  const scheduleRescan = () => {
    if (rescanTimer) clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => controller.refreshWorkspaceScan(), 250);
  };
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{v,sv,vh,svh,py,f}");
  watcher.onDidCreate(scheduleRescan);
  watcher.onDidDelete(scheduleRescan);
  watcher.onDidChange((uri) => {
    if (uri.fsPath.endsWith(".py") || uri.fsPath.endsWith(".v") || uri.fsPath.endsWith(".sv")) {
      scheduleRescan();
    }
  });
  context.subscriptions.push(watcher);

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = "silleypoint.runSimulation";
  statusBarItem.text = "$(play) SilleyPoint Sim";
  statusBarItem.tooltip = "Compile with Verilator and run cocotb/pyuvm simulation";
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);
}

export function deactivate(): void {
  // Handled via SilleyPointController.dispose()
}
