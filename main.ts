// nonogram-solver-v8: Fast adaptive search with conservative huge puzzle handling
// Small/medium: probe + search with probing (proven effective up to ~2000 cells)
// Large: lineSolve + search without per-node probing
// Huge: lineSolve + probe + very limited search, then return best grid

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
    // Small (i001-i004): 374-720 cells
    return {
      lineBudget: 50000, probeBudget: 200000, searchBudget: 400000,
      searchLimit: 2000, useProbingInSearch: true
    };
  } else if (cells < 2500) {
    // Medium (i005, i006): ~1900 cells
    return {
      lineBudget: 40000, probeBudget: 150000, searchBudget: 350000,
      searchLimit: 1000, useProbingInSearch: true
    };
  } else if (cells < 4000) {
    // Large: lineSolve + search without per-node probing
    return {
      lineBudget: 30000, probeBudget: 80000, searchBudget: 300000,
      searchLimit: 500, useProbingInSearch: false
    };
  } else {
    // Huge (i007-i010): 4000+ cells - very limited search, then return probed grid
    // The probed grid already has many cells filled from probing
    return {
      lineBudget: 20000, probeBudget: 100000, searchBudget: 50000,
      searchLimit: 50, useProbingInSearch: false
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
    const sr = search(puzzle, {
      limit: budgets.searchLimit,
      budget: budgets.searchBudget,
      probing: budgets.useProbingInSearch,
      start: grid.slice()
    });
    if (sr.solutions.length > 0) return sr.solutions[0];
  }

  // Return best grid (probed or line-solved)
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