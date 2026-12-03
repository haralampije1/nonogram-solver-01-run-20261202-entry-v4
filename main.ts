// nonogram-solver-v5: Improved adaptive search using kit's primitives
// Uses lineSolve -> probe -> search with probing at each node
// Better budget allocation per puzzle size

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Import the kit's nonogram primitives (copied from kit for self-contained entry)
import {
  UNKNOWN, FILLED, EMPTY,
  makePuzzle,
  lineSolve,
  probe,
  search,
  verify,
  solveLine
} from './nonogram.mjs';

// Adaptive budget calculator based on puzzle size
function getBudgets(puzzle: any) {
  const cells = puzzle.width * puzzle.height;

  if (cells < 1000) {
    // Small (i001-i004): 374-720 cells - full probing + deep search
    return {
      lineBudget: 50000,
      probeBudget: 200000,
      searchBudget: 400000,
      searchLimit: 1000,
      useProbingInSearch: true
    };
  } else if (cells < 2500) {
    // Medium (i005, i006): ~1900 cells - probing + search with probing
    return {
      lineBudget: 40000,
      probeBudget: 150000,
      searchBudget: 300000,
      searchLimit: 500,
      useProbingInSearch: true
    };
  } else if (cells < 4000) {
    // Large: lineSolve + search without per-node probing (too slow)
    return {
      lineBudget: 30000,
      probeBudget: 80000,
      searchBudget: 200000,
      searchLimit: 200,
      useProbingInSearch: false
    };
  } else {
    // Huge (i007-i010): 4000+ cells - lineSolve + limited search
    return {
      lineBudget: 20000,
      probeBudget: 50000,
      searchBudget: 100000,
      searchLimit: 50,
      useProbingInSearch: false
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

// Main solver using kit's primitives with adaptive budgets
function solveAdvanced(puzzle: any): Int8Array {
  const { width, height } = puzzle;
  const totalCells = width * height;
  const grid = new Int8Array(totalCells);
  const budgets = getBudgets(puzzle);

  // Phase 1: Line solving to fixed point
  let r = lineSolve(puzzle, grid, budgets.lineBudget);
  if (r.status === 'solved') return grid;
  if (r.status === 'contradiction') return grid;

  // Phase 2: Probing (if budget allows)
  if (r.status === 'stuck') {
    r = probe(puzzle, grid, budgets.probeBudget);
    if (r.status === 'solved') return grid;
    if (r.status === 'contradiction') return grid;
  }

  // Phase 3: Search with the kit's search function
  // Use probing at each node for small/medium puzzles
  if (r.status === 'stuck') {
    const searchResult = search(puzzle, {
      limit: budgets.searchLimit,
      budget: budgets.searchBudget,
      probing: budgets.useProbingInSearch,
      start: grid.slice()
    });

    if (searchResult.solutions.length > 0) {
      return searchResult.solutions[0];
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