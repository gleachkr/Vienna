// The parts of @aufbau/compiler's and @aufbau/verifier's APIs the demo test
// uses; the packages ship without type declarations.
declare module "@aufbau/compiler" {
  export interface CompileDiagnostic {
    severity?: string;
    message?: string;
    file?: string;
    /** The error's name: `OpenGoal` for an open goal. */
    error?: string;
  }
  export interface CompileResult {
    ok: boolean;
    diagnostics?: CompileDiagnostic[];
    /** On success: the root joined with its imports, as the MMB was built. */
    joinedMm0?: string;
    mmbBytes?: Uint8Array;
  }
  export interface Compiler {
    compileFiles(request: {
      files: Array<{ path: string; text: string }>;
      root: string;
      proof?: string | null;
    }): CompileResult;
  }
  export function loadCompiler(): Promise<Compiler>;
}

declare module "@aufbau/verifier" {
  export interface Verdict {
    ok: boolean;
    phase: string;
    message: string;
  }
  export interface Verifier {
    verifyPair(mm0: string, mmb: Uint8Array): Verdict;
  }
  export function loadVerifier(): Promise<Verifier>;
}
