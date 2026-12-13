import { ModuleInfo, PortInfo } from "./types";

function detectClockPort(ports: PortInfo[]): PortInfo | undefined {
  const inputs = ports.filter((p) => p.direction === "input");
  return inputs.find((p) => /^(i_)?(clk|clock|aclk|pclk|hclk|sclk)(_i)?$/i.test(p.name))
    || inputs.find((p) => /clk|clock/i.test(p.name));
}

function detectResetPort(ports: PortInfo[]): { port?: PortInfo; activeLow: boolean } {
  const inputs = ports.filter((p) => p.direction === "input");
  const port =
    inputs.find((p) => /^(i_)?(a?rst_?n|a?reset_?n|rstn|n_?rst)(_i)?$/i.test(p.name)) ||
    inputs.find((p) => /^(i_)?(rst|reset)(_i)?$/i.test(p.name)) ||
    inputs.find((p) => /rst|reset/i.test(p.name));
  if (!port) {
    return { activeLow: false };
  }
  const activeLow = /(?:_n|rstn|resetn|^nrst|^n_rst)/i.test(port.name);
  return { port, activeLow };
}

export function generateStarterTestbench(
  mod: ModuleInfo,
  framework: "pyuvm" | "cocotb" | "sv"
): string {
  const clkPort = detectClockPort(mod.ports);
  const { port: rstPort, activeLow } = detectResetPort(mod.ports);

  const ports: PortInfo[] = mod.ports;
  const dataInputs = ports.filter(
    (p) =>
      (p.direction === "input" || p.direction === "inout") &&
      p.name !== clkPort?.name &&
      p.name !== rstPort?.name
  );
  const outputs = mod.ports.filter((p) => p.direction === "output");

  const scalarDataInputs = dataInputs.filter((p) => !p.isInterface);
  const ifacePorts = ports.filter((p) => p.isInterface);
  const scalarOutputs = outputs.filter((p) => !p.isInterface);

  if (framework === "sv") {
    return buildSvTemplate(mod, clkPort, rstPort, activeLow, scalarDataInputs, scalarOutputs, ifacePorts);
  }
  if (framework === "cocotb") {
    return buildCocotbTemplate(mod, clkPort, rstPort, activeLow, scalarDataInputs, scalarOutputs, ifacePorts);
  }
  return buildPyuvmTemplate(mod, clkPort, rstPort, activeLow, scalarDataInputs, scalarOutputs, ifacePorts);
}

function buildCocotbTemplate(
  mod: ModuleInfo,
  clkPort: PortInfo | undefined,
  rstPort: PortInfo | undefined,
  activeLow: boolean,
  dataInputs: PortInfo[],
  outputs: PortInfo[],
  ifacePorts: PortInfo[]
): string {
  const ifaceComments = ifacePorts
    .map((p) => `    # Interface port '${p.name}' (${p.widthExpr}): drive members via dut.${p.name}.<signal>.value`)
    .join("\n");
  const initInputs = [ifaceComments, dataInputs.map((p) => `    dut.${p.name}.value = 0`).join("\n")]
    .filter(Boolean)
    .join("\n");
  const randDrive = dataInputs
    .map((p) => {
      const maxVal = p.bitWidth <= 16 ? (1 << p.bitWidth) - 1 : 0xffff;
      return `        dut.${p.name}.value = random.randint(0, ${maxVal})`;
    })
    .join("\n");
  const sampleOut = outputs
    .map((p) => `dut.${p.name}={int(dut.${p.name}.value)}`)
    .join(", ");

  const lines: string[] = [
    `import random`,
    `import cocotb`,
    `from cocotb.clock import Clock`,
    `from cocotb.triggers import ${clkPort ? "FallingEdge, RisingEdge, " : ""}ReadOnly, Timer`,
    ``,
    ``,
    `@cocotb.test()`,
    `async def test_${mod.name}_smoke(dut):`,
    `    """Auto-generated starter cocotb testbench for module '${mod.name}'."""`,
  ];

  if (clkPort) {
    lines.push(`    cocotb.start_soon(Clock(dut.${clkPort.name}, 10, unit="ns").start())`);
  }
  if (initInputs) {
    lines.push(initInputs);
  }
  if (rstPort) {
    const assertVal = activeLow ? 0 : 1;
    const deassertVal = activeLow ? 1 : 0;
    lines.push(`    dut.${rstPort.name}.value = ${assertVal}`);
    if (clkPort) {
      lines.push(`    for _ in range(3):`);
      lines.push(`        await RisingEdge(dut.${clkPort.name})`);
      lines.push(`    await FallingEdge(dut.${clkPort.name})`);
    } else {
      lines.push(`    await Timer(20, unit="ns")`);
    }
    lines.push(`    dut.${rstPort.name}.value = ${deassertVal}`);
  }

  lines.push(``);
  lines.push(`    for cycle in range(20):`);
  if (clkPort) {
    lines.push(`        await FallingEdge(dut.${clkPort.name})`);
  }
  if (randDrive) {
    lines.push(randDrive);
  }
  if (clkPort) {
    lines.push(`        await RisingEdge(dut.${clkPort.name})`);
  } else {
    lines.push(`        await Timer(10, unit="ns")`);
  }
  lines.push(`        await ReadOnly()`);
  if (sampleOut) {
    lines.push(`        dut._log.info(f"cycle={cycle}: ${sampleOut}")`);
  } else {
    lines.push(`        dut._log.info(f"cycle={cycle}")`);
  }
  lines.push(``);
  return lines.join("\n");
}

function buildPyuvmTemplate(
  mod: ModuleInfo,
  clkPort: PortInfo | undefined,
  rstPort: PortInfo | undefined,
  activeLow: boolean,
  dataInputs: PortInfo[],
  outputs: PortInfo[],
  ifacePorts: PortInfo[]
): string {
  const itemInitArgs = dataInputs.map((p) => `${p.name}=0`).join(", ");
  const itemFields =
    dataInputs.map((p) => `        self.${p.name} = ${p.name}`).join("\n") ||
    `        self.dummy = 0`;
  const outFields =
    outputs.map((p) => `        self.${p.name} = 0`).join("\n") || "";
  const seqAssign = dataInputs
    .map((p) => {
      const maxVal = p.bitWidth <= 16 ? (1 << p.bitWidth) - 1 : 0xffff;
      return `                ${p.name}=random.randint(0, ${maxVal}),`;
    })
    .join("\n");
  const drvZero =
    dataInputs.map((p) => `        self.dut.${p.name}.value = 0`).join("\n") ||
    `        pass`;
  const drvAssign =
    dataInputs.map((p) => `            self.dut.${p.name}.value = item.${p.name}`).join("\n") ||
    `            pass`;
  const monInputs =
    dataInputs
      .map((p) => `                ${p.name}=int(self.dut.${p.name}.value),`)
      .join("\n") || "";
  const monOutputs =
    outputs
      .map((p) => `            item.${p.name} = int(self.dut.${p.name}.value)`)
      .join("\n") || "";

  const title = mod.name
    .split("_")
    .filter(Boolean)
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join("");

  const clockWait = clkPort
    ? `            await FallingEdge(self.dut.${clkPort.name})\n${drvAssign}\n            await RisingEdge(self.dut.${clkPort.name})`
    : `${drvAssign}\n            await Timer(10, unit="ns")`;

  const monWait = clkPort
    ? `            await RisingEdge(self.dut.${clkPort.name})\n            await ReadOnly()`
    : `            await Timer(10, unit="ns")\n            await ReadOnly()`;

  const rstWaitBlock = rstPort
    ? `        await Timer(1, unit="ps")\n        while int(self.dut.${rstPort.name}.value) == ${activeLow ? 0 : 1}:\n            await ${
        clkPort ? `RisingEdge(self.dut.${clkPort.name})` : `Timer(5, unit="ns")`
      }\n            await ReadOnly()`
    : `        await Timer(1, unit="ps")`;

  const rstSkipBlock = rstPort
    ? `            if int(self.dut.${rstPort.name}.value) == ${activeLow ? 0 : 1}:\n                continue`
    : ``;

  const ifaceComments = ifacePorts
    .map((p) => `        # Interface port '${p.name}' (${p.widthExpr}): drive members via dut.${p.name}.<signal>.value`)
    .join("\n");

  const resetBody: string[] = [`        dut = cocotb.top`];
  if (ifaceComments) resetBody.push(ifaceComments);
  if (clkPort) {
    resetBody.push(`        cocotb.start_soon(Clock(dut.${clkPort.name}, 10, unit="ns").start())`);
  }
  for (const p of dataInputs) {
    resetBody.push(`        dut.${p.name}.value = 0`);
  }
  if (rstPort) {
    const assertVal = activeLow ? 0 : 1;
    const deassertVal = activeLow ? 1 : 0;
    resetBody.push(`        dut.${rstPort.name}.value = ${assertVal}`);
    if (clkPort) {
      resetBody.push(`        for _ in range(3):`);
      resetBody.push(`            await RisingEdge(dut.${clkPort.name})`);
      resetBody.push(`        await FallingEdge(dut.${clkPort.name})`);
    } else {
      resetBody.push(`        await Timer(20, unit="ns")`);
    }
    resetBody.push(`        dut.${rstPort.name}.value = ${deassertVal}`);
  }

  return `import random

import cocotb
from cocotb.clock import Clock
from cocotb.triggers import ${clkPort ? "FallingEdge, RisingEdge, " : ""}ReadOnly, Timer
import pyuvm
from pyuvm import (
    ConfigDB,
    uvm_agent,
    uvm_analysis_port,
    uvm_driver,
    uvm_env,
    uvm_monitor,
    uvm_scoreboard,
    uvm_sequence,
    uvm_sequence_item,
    uvm_sequencer,
    uvm_test,
    uvm_tlm_analysis_fifo,
)


class ${title}SeqItem(uvm_sequence_item):
    def __init__(self, name="${mod.name}_item"${itemInitArgs ? ", " + itemInitArgs : ""}):
        super().__init__(name)
${itemFields}
${outFields}


class ${title}Sequence(uvm_sequence):
    async def body(self):
        for i in range(20):
            item = ${title}SeqItem(
                f"txn_{i}",
${seqAssign}
            )
            await self.start_item(item)
            await self.finish_item(item)


class ${title}Driver(uvm_driver):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")

    async def run_phase(self):
${drvZero}
        while True:
            item = await self.seq_item_port.get_next_item()
${clockWait}
            self.seq_item_port.item_done()


class ${title}Monitor(uvm_monitor):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")
        self.ap = uvm_analysis_port("ap", self)

    async def run_phase(self):
${rstWaitBlock}
        while True:
${monWait}
${rstSkipBlock}
            item = ${title}SeqItem(
                "mon_item",
${monInputs}
            )
${monOutputs}
            self.ap.write(item)


class ${title}Scoreboard(uvm_scoreboard):
    def build_phase(self):
        self.fifo = uvm_tlm_analysis_fifo("fifo", self)
        self.observed = 0

    async def run_phase(self):
        while True:
            item = await self.fifo.get()
            self.observed += 1
            # TODO: Add reference-model checks for ${mod.name} outputs

    def report_phase(self):
        self.logger.info(f"Observed {self.observed} cycles on ${mod.name}.")


class ${title}Agent(uvm_agent):
    def build_phase(self):
        self.seqr = uvm_sequencer("seqr", self)
        self.driver = ${title}Driver("driver", self)
        self.monitor = ${title}Monitor("monitor", self)

    def connect_phase(self):
        self.driver.seq_item_port.connect(self.seqr.seq_item_export)


class ${title}Env(uvm_env):
    def build_phase(self):
        self.agent = ${title}Agent("agent", self)
        self.scoreboard = ${title}Scoreboard("scoreboard", self)

    def connect_phase(self):
        self.agent.monitor.ap.connect(self.scoreboard.fifo.analysis_export)


@pyuvm.test()
class ${title}SmokeTest(uvm_test):
    def build_phase(self):
        ConfigDB().set(None, "*", "DUT", cocotb.top)
        self.env = ${title}Env("env", self)

    async def run_phase(self):
        self.raise_objection()
${resetBody.join("\n")}
        seq = ${title}Sequence("smoke_seq")
        await seq.start(self.env.agent.seqr)
        await Timer(20, unit="ns")
        self.drop_objection()
`;
}

function formatSvWidthDecl(p: PortInfo): string {
  if (p.widthExpr) return `${p.widthExpr} `;
  if (p.bitWidth > 1) return `[${p.bitWidth - 1}:0] `;
  return "";
}

function buildSvTemplate(
  mod: ModuleInfo,
  clkPort: PortInfo | undefined,
  rstPort: PortInfo | undefined,
  activeLow: boolean,
  dataInputs: PortInfo[],
  outputs: PortInfo[],
  ifacePorts: PortInfo[]
): string {
  const decls: string[] = [];
  if (clkPort) decls.push(`  logic ${clkPort.name} = 1'b0;`);
  if (rstPort) decls.push(`  logic ${rstPort.name} = ${activeLow ? "1'b0" : "1'b1"};`);
  for (const p of dataInputs) {
    decls.push(`  logic ${formatSvWidthDecl(p)}${p.name} = '0;`);
  }
  for (const p of outputs) {
    decls.push(`  logic ${formatSvWidthDecl(p)}${p.name};`);
  }
  for (const ip of ifacePorts) {
    const ifType = ip.widthExpr.split(".")[0] || "interface";
    decls.push(`  ${ifType} ${ip.name}(${clkPort ? `.${clkPort.name}(${clkPort.name})` : ""});`);
  }

  const portConns = mod.ports.map((p) => `    .${p.name}(${p.name})`).join(",\n");
  const stimulusLines = dataInputs
    .map((p) => `      ${p.name} <= ${p.bitWidth}'($urandom());`)
    .join("\n");
  const outSample = outputs.length > 0 ? outputs[0].name : "";

  const lines: string[] = [
    "`timescale 1ns/1ps",
    "",
    `module tb_${mod.name};`,
    ...decls,
    "",
    ...(clkPort ? [`  always #5 ${clkPort.name} = ~${clkPort.name};`, ""] : []),
    `  ${mod.name} u_dut (`,
    portConns,
    "  );",
    "",
    "  int err_count = 0;",
    "",
    "  initial begin",
    `    $dumpfile("dump.fst");`,
    `    $dumpvars(0, tb_${mod.name});`,
    "",
  ];

  if (rstPort) {
    const deassert = activeLow ? "1'b1" : "1'b0";
    if (clkPort) {
      lines.push(`    repeat (3) @(posedge ${clkPort.name});`);
      lines.push(`    @(negedge ${clkPort.name});`);
    } else {
      lines.push("    #20;");
    }
    lines.push(`    ${rstPort.name} = ${deassert};`);
  }

  lines.push("");
  lines.push("    for (int cyc = 0; cyc < 24; cyc++) begin");
  if (clkPort) {
    lines.push(`      @(negedge ${clkPort.name});`);
  } else {
    lines.push("      #5;");
  }
  if (stimulusLines) {
    lines.push(stimulusLines);
  }
  if (clkPort) {
    lines.push(`      @(posedge ${clkPort.name});`);
  } else {
    lines.push("      #5;");
  }
  if (outSample) {
    lines.push("      #1;");
    lines.push(`      if (^${outSample} === 1'bx) begin`);
    lines.push(`        $error("Unknown X observed on ${outSample} at cycle %0d", cyc);`);
    lines.push("        err_count++;");
    lines.push("      end");
  }
  lines.push("    end");
  lines.push("");
  lines.push('    if (err_count == 0) begin');
  lines.push(`      $display("[PASS] test_${mod.name}_smoke completed without errors");`);
  lines.push("    end else begin");
  lines.push(`      $fatal(1, "[FAIL] test_%s_smoke failed with %0d error(s)", "${mod.name}", err_count);`);
  lines.push("    end");
  lines.push("    $finish;");
  lines.push("  end");
  lines.push("endmodule");
  lines.push("");
  return lines.join("\n");
}
