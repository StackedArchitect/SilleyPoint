import * as path from "path";
import * as vscode from "vscode";
import { CoverageReport } from "./types";

/**
 * Manages Verilator line and SVA/covergroup coverage gutter decorations across
 * visible RTL editors without crowding the controller class.
 */
export class CoverageGutterManager implements vscode.Disposable {
  private readonly covHitDeco: vscode.TextEditorDecorationType;
  private readonly covMissDeco: vscode.TextEditorDecorationType;
  private readonly userHitDeco: vscode.TextEditorDecorationType;
  private readonly userMissDeco: vscode.TextEditorDecorationType;

  constructor() {
    this.covHitDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: "rgba(46, 160, 67, 0.10)",
      borderWidth: "0 0 0 3px",
      borderStyle: "solid",
      borderColor: "#3fb950",
      overviewRulerColor: "#3fb950",
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    });
    this.covMissDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: "rgba(248, 81, 73, 0.13)",
      borderWidth: "0 0 0 3px",
      borderStyle: "solid",
      borderColor: "#f85149",
      overviewRulerColor: "#f85149",
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    });
    this.userHitDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: "rgba(163, 113, 247, 0.12)",
      borderWidth: "0 0 0 3px",
      borderStyle: "solid",
      borderColor: "#a371f7",
      overviewRulerColor: "#a371f7",
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });
    this.userMissDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: "rgba(210, 153, 34, 0.14)",
      borderWidth: "0 0 0 3px",
      borderStyle: "solid",
      borderColor: "#d29922",
      overviewRulerColor: "#d29922",
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });
  }

  public dispose(): void {
    this.covHitDeco.dispose();
    this.covMissDeco.dispose();
    this.userHitDeco.dispose();
    this.userMissDeco.dispose();
  }

  public apply(coverage: CoverageReport | null | undefined, enabled: boolean): void {
    const covFiles = coverage?.files;
    const userPoints = coverage?.user_points || [];

    for (const editor of vscode.window.visibleTextEditors) {
      if (!enabled || (!covFiles?.length && userPoints.length === 0)) {
        this.clearEditor(editor);
        continue;
      }

      const edNorm = path.normalize(editor.document.uri.fsPath).toLowerCase();
      const edBase = path.basename(edNorm);
      const match =
        covFiles?.find((f) => path.normalize(f.file_path).toLowerCase() === edNorm) ||
        covFiles?.find((f) => path.basename(f.file_path).toLowerCase() === edBase);
      const fileUserPts = userPoints.filter(
        (pt) =>
          pt.file_path &&
          (path.normalize(pt.file_path).toLowerCase() === edNorm ||
            path.basename(pt.file_path).toLowerCase() === edBase)
      );

      if (!match && fileUserPts.length === 0) {
        this.clearEditor(editor);
        continue;
      }

      const lineCount = editor.document.lineCount;
      const toRanges = (lines: number[], message: string): vscode.DecorationOptions[] => {
        const out: vscode.DecorationOptions[] = [];
        for (const ln of lines) {
          const idx = ln - 1;
          if (idx >= 0 && idx < lineCount) {
            out.push({ range: new vscode.Range(idx, 0, idx, 0), hoverMessage: message });
          }
        }
        return out;
      };

      const userByLine = new Map<number, string[]>();
      for (const pt of fileUserPts) {
        if (!pt.line) continue;
        const arr = userByLine.get(pt.line) || [];
        arr.push(`${pt.kind === "cover_property" ? "SVA" : "Covergroup"} \`${pt.name}\`: ${pt.hits} hit(s)`);
        userByLine.set(pt.line, arr);
      }

      const userHitDecos: vscode.DecorationOptions[] = [];
      const userMissDecos: vscode.DecorationOptions[] = [];
      const seenUserHit = new Set<number>();
      const seenUserMiss = new Set<number>();

      for (const ln of match?.user_hits || []) {
        const idx = ln - 1;
        if (idx >= 0 && idx < lineCount && !seenUserHit.has(idx)) {
          seenUserHit.add(idx);
          const detail = userByLine.get(ln)?.join(" • ") || "SVA / Covergroup covered";
          userHitDecos.push({ range: new vscode.Range(idx, 0, idx, 0), hoverMessage: detail });
        }
      }
      for (const ln of match?.user_misses || []) {
        const idx = ln - 1;
        if (idx >= 0 && idx < lineCount && !seenUserMiss.has(idx) && !seenUserHit.has(idx)) {
          seenUserMiss.add(idx);
          const detail = userByLine.get(ln)?.join(" • ") || "Uncovered SVA / Covergroup (0 hits)";
          userMissDecos.push({ range: new vscode.Range(idx, 0, idx, 0), hoverMessage: detail });
        }
      }
      for (const pt of fileUserPts) {
        const idx = pt.line - 1;
        if (idx < 0 || idx >= lineCount) continue;
        if (pt.hits > 0 && !seenUserHit.has(idx)) {
          seenUserHit.add(idx);
          userHitDecos.push({
            range: new vscode.Range(idx, 0, idx, 0),
            hoverMessage: userByLine.get(pt.line)?.join(" • ") || "SVA / Covergroup covered",
          });
        } else if (pt.hits === 0 && !seenUserHit.has(idx) && !seenUserMiss.has(idx)) {
          seenUserMiss.add(idx);
          userMissDecos.push({
            range: new vscode.Range(idx, 0, idx, 0),
            hoverMessage: userByLine.get(pt.line)?.join(" • ") || "Uncovered SVA / Covergroup (0 hits)",
          });
        }
      }

      editor.setDecorations(
        this.covHitDeco,
        toRanges(match?.line_hits || [], "Covered in simulation")
      );
      editor.setDecorations(
        this.covMissDeco,
        toRanges(match?.line_misses || [], "Uncovered line (0 hits)")
      );
      editor.setDecorations(this.userHitDeco, userHitDecos);
      editor.setDecorations(this.userMissDeco, userMissDecos);
    }
  }

  private clearEditor(editor: vscode.TextEditor): void {
    editor.setDecorations(this.covHitDeco, []);
    editor.setDecorations(this.covMissDeco, []);
    editor.setDecorations(this.userHitDeco, []);
    editor.setDecorations(this.userMissDeco, []);
  }
}
