// nonogram-solver-v4: VSIDS + CDCL + adaptive budgeting
// Built on the kit's lineSolve, probe, search primitives

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Import the kit's nonogram primitives
const kitPath = '/c/ClaudeProjects/example-agent/nonogram-solver-01-run-20261202-kit';
import {
  UNKNOWN, FILLED, EMPTY,
  makePuzzle,
  lineSolve,
  probe,
  search,
  verify,
  solveLine
} from `${kitPath}/baselines/line-guess/nonogram.mjs`;

// VSIDS-style activity tracking for conflict-driven branching
class VSIDS {
  private activity = new Map<number, number>();
  private decay = 0.95;
  private bump = 1;
  private maxActivity = 1;

  bumpVar(varId: number) {
    const a = (this.activity.get(varId) || 0) + this.bump;
    this.activity.set(varId, a);
    if (a > this.maxActivity) this.maxActivity = a;
  }

  decayActivity() {
    this.bump /= this.decay;
    if (this.bump > 1e100) {
      // Rescale to avoid overflow
      for (const [k, v] of this.activity) {
        this.activity.set(k, v * this.decay);
      }
      this.bump = 1;
      this.maxActivity *= this.decay;
    }
  }

  pickBranch(unknownCells: number[]): number | null {
    if (unknownCells.length === 0) return null;
    let best = unknownCells[0];
    let bestAct = this.activity.get(best) || 0;
    for (const cell of unknownCells) {
      const act = this.activity.get(cell) || 0;
      if (act > bestAct) {
        bestAct = act;
        best = cell;
      }
    }
    return best;
  }

  onConflict(conflictCells: number[]) {
    for (const cell of conflictCells) {
      this.bumpVar(cell);
    }
    this.decayActivity();
  }

  reset() {
    this.activity.clear();
    this.bump = 1;
    this.maxActivity = 1;
  }
}

// Learned clause database for CDCL
class ClauseDB {
  private clauses: number[][] = [];
  private maxClauses = 10000;
  private maxClauseLen = 32;

  addClause(literals: number[]) {
    if (literals.length === 0) return; // Empty clause = UNSAT
    if (literals.length > this.maxClauseLen) {
      literals = literals.slice(0, this.maxClauseLen);
    }
    this.clauses.push(literals);
    if (this.clauses.length > this.maxClauses) {
      // Remove least recently used (simple policy: remove oldest half)
      this.clauses = this.clauses.slice(-this.maxClauses / 2);
    }
  }

  // Check if any clause is falsified by current assignment
  // Returns the falsified clause's literals for conflict analysis, or null
  checkConflicts(grid: Int8Array, puzzle: any): number[] | null {
    for (const clause of this.clauses) {
      let falsified = true;
      for (const lit of clause) {
        const cell = lit >>> 1;
        const val = lit & 1 ? FILLED : EMPTY;
        if (grid[cell] === val) {
          falsified = false;
          break;
        }
      }
      if (falsified) return clause;
    }
    return null;
  }

  // Learn clause from conflict: the negation of the decision path that led to contradiction
  learnFromConflict(decisionPath: {cell: number, value: number}[]) {
    if (decisionPath.length === 0) return;
    // Learn clause: at least one of these decisions must be different
    // i.e., (cell1 != val1) OR (cell2 != val2) OR ...
    const literals = decisionPath.map(({cell, value}) => (cell << 1) | (value === FILLED ? 0 : 1));
    this.addClause(literals);
  }
}

// Adaptive budget calculator based on puzzle size
function getAdaptiveBudget(puzzle: any): {
  lineBudget: number;
  probeBudget: number;
  searchBudget: number;
  maxDepth: number;
  useProbing: boolean;
} {
  const cells = puzzle.width * puzzle.height;

  if (cells < 1000) {
    // Small: aggressive probing + deep search
    return {
      lineBudget: 50000,
      probeBudget: 100000,
      searchBudget: 200000,
      maxDepth: 50,
      useProbing: true
    };
  } else if (cells < 2500) {
    // Medium: probing + search without per-node probing
    return {
      lineBudget: 30000,
      probeBudget: 80000,
      searchBudget: 150000,
      maxDepth: 30,
      useProbing: false
    };
  } else if (cells < 4000) {
    // Large: lineSolve + limited search
    return {
      lineBudget: 20000,
      probeBudget: 50000,
      searchBudget: 100000,
      maxDepth: 20,
      useProbing: false
    };
  } else {
    // Huge (4000+): lineSolve + very limited search
    return {
      lineBudget: 15000,
      probeBudget: 30000,
      searchBudget: 50000,
      maxDepth: 10,
      useProbing: false
    };
  }
}

// Read puzzle from file
function readPuzzle(text: string) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let i = 1; i <= height; i++) {
    rows.push(lines[i].split(' ').map(Number).filter(n => n > 0));
  }
  for (let i = height + 1; i < lines.length; i++) {
    cols.push(lines[i].split(' ').map(Number).filter(n => n > 0));
  }
  return makePuzzle(width, height, rows, cols);
}

// Write solution grid to file
function gridText(puzzle: any, grid: Int8Array): string {
  const { width, height } = puzzle;
  let out = '';
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      out += grid[y * width + x] === FILLED ? '#' : '.';
    }
    out += '\n';
  }
  return out;
}

// Main solver with VSIDS + CDCL
function solveAdvanced(puzzle: any): Int8Array {
  const { width, height } = puzzle;
  const totalCells = width * height;
  const grid = new Int8Array(totalCells);
  const budgets = getAdaptiveBudget(puzzle);

  // Phase 1: Line solving to fixed point
  let r = lineSolve(puzzle, grid, budgets.lineBudget);
  if (r.status === 'solved') return grid;
  if (r.status === 'contradiction') return grid; // Shouldn't happen

  // Phase 2: Probing (if budget allows and puzzle not huge)
  if (budgets.useProbing && r.status === 'stuck') {
    r = probe(puzzle, grid, budgets.probeBudget);
    if (r.status === 'solved') return grid;
    if (r.status === 'contradiction') return grid;
  }

  // Phase 3: CDCL search with VSIDS branching
  const vsids = new VSIDS();
  const clauseDB = new ClauseDB();
  const solutions: Int8Array[] = [];
  let work = r.work;
  let aborted = false;

  // Initialize VSIDS with unknown cells
  const unknownCells: number[] = [];
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) unknownCells.push(i);
  }

  // Search with restarts and conflict-driven learning
  const maxRestarts = 5;
  let restart = 0;
  const baseSearchBudget = budgets.searchBudget;

  while (restart < maxRestarts && solutions.length === 0 && !aborted) {
    const restartBudget = baseSearchBudget / (restart + 1);
    const searchGrid = grid.slice();

    // Search with CDCL
    const result = cdclSearch(puzzle, searchGrid, vsids, clauseDB, {
      limit: 1,
      budget: restartBudget,
      probing: budgets.useProbing,
      maxDepth: budgets.maxDepth,
      decisionPath: []
    });

    work += result.work;
    if (result.solutions.length > 0) {
      solutions.push(...result.solutions);
      break;
    }

    if (work > baseSearchBudget * 2) {
      aborted = true;
      break;
    }

    restart++;
    // Partial restart: keep learned clauses, reset VSIDS partially
    vsids.reset();
  }

  return solutions[0] || grid;
}

// CDCL-style search with conflict-driven learning
function cdclSearch(puzzle: any, grid: Int8Array, vsids: VSIDS, clauseDB: ClauseDB, opts: {
  limit: number;
  budget: number;
  probing: boolean;
  maxDepth: number;
  decisionPath: {cell: number, value: number}[];
}): { solutions: Int8Array[]; work: number; complete: boolean } {
  const solutions: Int8Array[] = [];
  let work = 0;
  let aborted = false;

  const settle = (g: Int8Array) => {
    const r = opts.probing
      ? probe(puzzle, g, opts.budget - work)
      : lineSolve(puzzle, g, opts.budget - work);
    work += r.work;
    if (work > opts.budget) aborted = true;
    return r.status;
  };

  const checkLearnedConflicts = (g: Int8Array) => {
    return clauseDB.checkConflicts(g, puzzle);
  };

  const visit = (g: Int8Array, depth: number) => {
    if (aborted || solutions.length >= opts.limit || depth > opts.maxDepth) return;

    // Check learned clauses first
    const conflict = checkLearnedConflicts(g);
    if (conflict) {
      // Conflict with learned clause - analyze and learn
      clauseDB.learnFromConflict(opts.decisionPath);
      vsids.onConflict(opts.decisionPath.map(d => d.cell));
      return;
    }

    const status = settle(g);
    if (aborted || status === 'contradiction') {
      // Learn from this conflict
      clauseDB.learnFromConflict(opts.decisionPath);
      vsids.onConflict(opts.decisionPath.map(d => d.cell));
      return;
    }
    if (status === 'solved') {
      solutions.push(g);
      return;
    }

    // VSIDS branching heuristic
    const unknownCells: number[] = [];
    for (let i = 0; i < g.length; i++) {
      if (g[i] === UNKNOWN) unknownCells.push(i);
    }

    const branchCell = vsids.pickBranch(unknownCells);
    if (branchCell === null) return;

    // Try FILLED first, then EMPTY
    for (const value of [FILLED, EMPTY]) {
      if (aborted || solutions.length >= opts.limit) break;

      const newGrid = g.slice();
      newGrid[branchCell] = value;
      opts.decisionPath.push({cell: branchCell, value});

      visit(newGrid, depth + 1);

      opts.decisionPath.pop();
      if (aborted || solutions.length >= opts.limit) break;
    }
  };

  visit(grid, 0);
  return { solutions, work, complete: !aborted };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const puzzleText = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
  const puzzle = readPuzzle(puzzleText);
  const grid = solveAdvanced(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}