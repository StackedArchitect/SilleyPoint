`ifndef RISCV_DEFINES_VH
`define RISCV_DEFINES_VH

// RV32I Base Opcodes (bits [6:0])
`define OPC_LUI    7'b0110111
`define OPC_AUIPC  7'b0010111
`define OPC_JAL    7'b1101111
`define OPC_JALR   7'b1100111
`define OPC_BRANCH 7'b1100011
`define OPC_LOAD   7'b0000011
`define OPC_STORE  7'b0100011
`define OPC_OPIMM  7'b0010011
`define OPC_OP     7'b0110011
`define OPC_MISC   7'b0001111
`define OPC_SYSTEM 7'b1110011

// ALU Operations (4-bit control)
`define ALU_ADD    4'd0
`define ALU_SUB    4'd1
`define ALU_SLL    4'd2
`define ALU_SLT    4'd3
`define ALU_SLTU   4'd4
`define ALU_XOR    4'd5
`define ALU_SRL    4'd6
`define ALU_SRA    4'd7
`define ALU_OR     4'd8
`define ALU_AND    4'd9
`define ALU_PASS_B 4'd10

// Data Memory Access Width Encodings (funct3)
`define MEM_BYTE   3'd0
`define MEM_HALF   3'd1
`define MEM_WORD   3'd2
`define MEM_BYTEU  3'd4
`define MEM_HALFU  3'd5

// Forwarding Mux Selectors
`define FWD_NONE   2'b00
`define FWD_WB     2'b01
`define FWD_MEM    2'b10

// Zicsr Funct3 Sub-operations
`define CSR_RW     3'b001
`define CSR_RS     3'b010
`define CSR_RC     3'b011
`define CSR_RWI    3'b101
`define CSR_RSI    3'b110
`define CSR_RCI    3'b111

// Machine-Mode CSR Addresses
`define CSR_MSTATUS  12'h300
`define CSR_MISA     12'h301
`define CSR_MIE      12'h304
`define CSR_MTVEC    12'h305
`define CSR_MSCRATCH 12'h340
`define CSR_MEPC     12'h341
`define CSR_MCAUSE   12'h342
`define CSR_MTVAL    12'h343
`define CSR_MIP      12'h344
`define CSR_MCYCLE   12'hB00
`define CSR_MINSTRET 12'hB02
`define CSR_MHARTID  12'hF14

// Synchronous Exception Cause Codes (mcause[31] == 0)
`define CAUSE_MISALIGNED_FETCH 5'd0
`define CAUSE_ILLEGAL_INSTR    5'd2
`define CAUSE_BREAKPOINT       5'd3
`define CAUSE_MISALIGNED_LOAD  5'd4
`define CAUSE_MISALIGNED_STORE 5'd6
`define CAUSE_ECALL_M          5'd11

// Machine-Mode Interrupt Cause Codes (mcause[31] == 1)
`define IRQ_CAUSE_MSI          5'd3
`define IRQ_CAUSE_MTI          5'd7
`define IRQ_CAUSE_MEI          5'd11

// Memory-Mapped Signature & Halt Control
`define MMIO_SIG_ADDR          32'h80000000
`define MMIO_EXIT_ADDR         32'h80000004

`endif
