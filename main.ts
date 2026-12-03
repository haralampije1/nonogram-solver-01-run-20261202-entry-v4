// nonogram-solver-v7: Optimized adaptive search using kit's primitives
// Small/medium: probe + search with probing (proven effective up to ~2000 cells)
// Large: lineSolve + search without per-node probing (faster, larger budget)
// Huge: lineSolve + search without probing, much larger budget, iterative deepening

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
    // Small (i001-i004): 374-720 cells - full probing + deep search
    return {
      lineBudget: 50000, probeBudget: 200000, searchBudget: 400000,
      searchLimit: 2000, useProbingInSearch: true
    };
  } else if (cells < 2500) {
    // Medium (i005, i006): ~1900 cells - probing + search with probing
    return {
      lineBudget: 40000, probeBudget: 150000, searchBudget: 350000,
      searchLimit: 1000, useProbingInSearch: true
    };
  } else if (cells < 4000) {
    // Large: lineSolve + search without per-node probing (faster)
    return {
      lineBudget: 30000, probeBudget: 80000, searchBudget: 300000,
      searchLimit: 500, useProbingInSearch: false
    };
  } else {
    // Huge (i007-i010): 4000+ cells - lineSolve + iterative deepening search
    // Disable per-node probing (too slow), use large budget, many iterations
    return {
      lineBudget: 20000, probeBudget: 50000, searchBudget: 400000,
      searchLimit: 5000, useProbingInSearch: false, useIterative: true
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

// Iterative deepening search for huge puzzles
function iterativeSearch(puzzle: any, grid: Int8Array, budget: number): Int8Array | null {
  const limits = [100, 500, 2000, 5000, 10000, 20000];
  let work = 0;

  for (const limit of limits) {
    if (work > budget) break;
    const remaining = budget - work;
    const sr = search(puzzle, {
      limit: 1,
      budget: Math.min(remaining, budget / limits.length * 2),
      probing: false,
      start: grid.slice()
    });
    work += sr.work;
    if (sr.solutions.length > 0) return sr.solutions[0];
    // If search completed (exhausted tree), no solution exists with current constraints
    if (sr.complete && sr.solutions.length === 0) return null;
  }
  return null;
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
    if (budgets.useIterative) {
      // Iterative deepening for huge puzzles
      const sol = iterativeSearch(puzzle, grid, budgets.searchBudget);
      if (sol) return sol;
    } else {
      // Kit's search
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