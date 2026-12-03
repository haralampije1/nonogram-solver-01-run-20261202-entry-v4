// nonogram-solver-v6: SAT-style solver with VSIDS + CDCL for large puzzles
// Small/medium: kit's probe + search (proven effective)
// Large/huge: Custom CDCL with VSIDS branching, clause learning, restarts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  UNKNOWN, FILLED, EMPTY,
  makePuzzle,
  lineSolve,
  probe,
  search,
  verify,
  solveLine
} from './nonogram.mjs';

function getBudgets(puzzle: any) {
  const cells = puzzle.width * puzzle.height;

  if (cells < 1000) {
    return {
      lineBudget: 50000, probeBudget: 200000, searchBudget: 400000,
      searchLimit: 1000, useProbingInSearch: true
    };
  } else if (cells < 2500) {
    return {
      lineBudget: 40000, probeBudget: 150000, searchBudget: 300000,
      searchLimit: 500, useProbingInSearch: true
    };
  } else if (cells < 4000) {
    return {
      lineBudget: 30000, probeBudget: 80000, searchBudget: 250000,
      searchLimit: 200, useProbingInSearch: false
    };
  } else {
    // Huge: use custom CDCL solver
    return {
      lineBudget: 20000, probeBudget: 60000, searchBudget: 300000,
      searchLimit: 1000, useProbingInSearch: false, useCDCL: true
    };
  }
}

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

function gridText(puzzle: any, grid: Int8Array): string {
  const { width, height } = puzzle;
  let out = '';
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out += grid[y * width + x] === FILLED ? '#' : '.';
    out += '\n';
  }
  return out;
}

// VSIDS activity for conflict-driven branching
class VSIDS {
  private act = new Float64Array(0);
  private decay = 0.95;
  private inc = 1.0;
  private maxVar = 0;

  ensure(n: number) {
    if (n >= this.act.length) {
      const newAct = new Float64Array(n + 1);
      newAct.set(this.act);
      this.act = newAct;
    }
  }

  bump(v: number) {
    this.ensure(v);
    this.act[v] += this.inc;
    if (this.act[v] > 1e100) this.rescale();
  }

  rescale() {
    for (let i = 0; i < this.act.length; i++) this.act[i] *= this.decay;
    this.inc *= this.decay;
  }

  pick(unknown: number[]): number | null {
    if (unknown.length === 0) return null;
    let best = unknown[0], bestAct = this.act[best] || 0;
    for (const v of unknown) {
      const a = this.act[v] || 0;
      if (a > bestAct) { bestAct = a; best = v; }
    }
    return best;
  }
}

// Learned clause database
class ClauseDB {
  clauses: number[][] = [];
  private maxClauses = 5000;

  add(lits: number[]) {
    if (lits.length === 0 || lits.length > 32) return;
    this.clauses.push(lits);
    if (this.clauses.length > this.maxClauses) {
      this.clauses = this.clauses.slice(-this.maxClauses / 2);
    }
  }

  // Check if any clause is violated (all literals false)
  // Returns the violated clause for conflict analysis
  check(grid: Int8Array): number[] | null {
    for (const cl of this.clauses) {
      let violated = true;
      for (const lit of cl) {
        const v = lit >>> 1, val = (lit & 1) ? FILLED : EMPTY;
        if (grid[v] === val) { violated = false; break; }
      }
      if (violated) return cl;
    }
    return null;
  }

  // Learn clause from conflict: at least one decision must flip
  learn(decisions: {v: number, val: number}[]) {
    if (decisions.length === 0) return;
    const lits = decisions.map(d => (d.v << 1) | (d.val === FILLED ? 0 : 1));
    this.add(lits);
  }
}

// Custom CDCL search for large puzzles
function cdclSolve(puzzle: any, grid: Int8Array, budget: number): Int8Array | null {
  const { width, height } = puzzle;
  const n = width * height;
  const vsids = new VSIDS();
  const clauses = new ClauseDB();
  let work = 0;
  let solution: Int8Array | null = null;
  let aborted = false;

  const settle = (g: Int8Array) => {
    const r = lineSolve(puzzle, g, budget - work);
    work += r.work;
    if (work > budget) aborted = true;
    return r.status;
  };

  // Initialize VSIDS with all unknown cells
  const initialUnknown: number[] = [];
  for (let i = 0; i < n; i++) if (grid[i] === UNKNOWN) initialUnknown.push(i);

  const maxRestarts = 10;
  let restart = 0;

  while (restart < maxRestarts && solution === null && !aborted) {
    const restartBudget = budget / (restart + 1);
    const g = grid.slice();
    const decisions: {v: number, val: number}[] = [];

    const dfs = (g: Int8Array, depth: number) => {
      if (aborted || solution !== null || depth > 50) return;

      // Check learned clauses
      const conflict = clauses.check(g);
      if (conflict) {
        clauses.learn(decisions);
        for (const d of decisions) vsids.bump(d.v);
        return;
      }

      const status = settle(g);
      if (aborted || status === 'contradiction') {
        clauses.learn(decisions);
        for (const d of decisions) vsids.bump(d.v);
        return;
      }
      if (status === 'solved') {
        solution = g;
        return;
      }

      // VSIDS branching on unknown cells
      const unknown: number[] = [];
      for (let i = 0; i < n; i++) if (g[i] === UNKNOWN) unknown.push(i);
      const branch = vsids.pick(unknown);
      if (branch === null) return;

      for (const val of [FILLED, EMPTY]) {
        if (aborted || solution !== null) break;
        const ng = g.slice();
        ng[branch] = val;
        decisions.push({v: branch, val});
        dfs(ng, depth + 1);
        decisions.pop();
      }
    };

    dfs(g, 0);
    restart++;
  }

  return solution;
}

function solveAdvanced(puzzle: any): Int8Array {
  const { width, height } = puzzle;
  const totalCells = width * height;
  const grid = new Int8Array(totalCells);
  const budgets = getBudgets(puzzle);

  // Phase 1: Line solving
  let r = lineSolve(puzzle, grid, budgets.lineBudget);
  if (r.status === 'solved') return grid;
  if (r.status === 'contradiction') return grid;

  // Phase 2: Probing
  if (r.status === 'stuck') {
    r = probe(puzzle, grid, budgets.probeBudget);
    if (r.status === 'solved') return grid;
    if (r.status === 'contradiction') return grid;
  }

  // Phase 3: Search
  if (r.status === 'stuck') {
    if (budgets.useCDCL) {
      // Custom CDCL for huge puzzles
      const sol = cdclSolve(puzzle, grid, budgets.searchBudget);
      if (sol) return sol;
    } else {
      // Kit's search for small/medium/large
      const sr = search(puzzle, {
        limit: budgets.searchLimit,
        budget: budgets.searchBudget,
        probing: budgets.useProbingInSearch,
        start: grid.slice()
      });
      if (sr.solutions.length > 0) return sr.solutions[0];
    }
  }

  return grid;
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