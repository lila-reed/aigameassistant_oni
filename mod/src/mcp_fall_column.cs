using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>单列垂直剖面的一格。未揭示格由调用方返回 null，不能作为空气或支撑。</summary>
    internal sealed class FallCell
    {
        internal int Y;
        internal string Element;
        internal float Mass, Kelvin;
        internal bool Solid, Unstable, Ladder, Pole, Dig, Foundation, Planned, Liquid;
    }

    /// <summary>落点上已经明露的单堆固体元素。刻意不包含埋藏、仓储、轨上和装备物品。</summary>
    internal sealed class FallDebris
    {
        internal string Element;
        internal float Mass, Kelvin;
    }

    /// <summary>仅估计清空一段后上方第一串不稳定格的落点，既不发任务也不运行模拟。</summary>
    internal static class FallColumn
    {
        internal const int MaxClear = 64;
        private const int Scan = 256;

        private static object Floor(FallCell cell)
        {
            if (cell == null) return null;
            return new { y = cell.Y, element = cell.Element, foundation = cell.Foundation,
                unstable = cell.Unstable, dig = cell.Dig };
        }

        // 按落距逐格对应，不能因为整列里有同一种材料就把两个不同高度的质量合并。
        private static object LandingDebris(int bottom, List<FallCell> loose, Func<int, IEnumerable<FallDebris>> read)
        {
            if (read == null) return null;
            var seen = new List<(int y, FallCell from, FallDebris piece)>();
            for (int i = 0; i < loose.Count; i++)
                foreach (var piece in read(bottom + i))
                    if (piece.Mass > 0) seen.Add((bottom + i, loose[i], piece));
            var same = seen.Where(s => s.piece.Element == s.from.Element).ToList();
            var matches = same.GroupBy(s => s.y).Select(g =>
            {
                var from = g.First().from;
                double kg = g.Sum(s => (double)s.piece.Mass);
                return new { y = g.Key, sourceY = from.Y, element = from.Element,
                    fallingKg = from.Mass, fallingK = from.Kelvin, piles = g.Count(), massKg = kg,
                    massWeightedK = g.Sum(s => (double)s.piece.Mass * s.piece.Kelvin) / kg };
            }).OrderByDescending(s => s.massKg).ThenBy(s => s.y).ToList();
            return new { piles = seen.Count, massKg = seen.Sum(s => (double)s.piece.Mass),
                matchingPiles = same.Count, matchingKg = same.Sum(s => (double)s.piece.Mass),
                matchingCells = matches.Count, largestMatches = matches.Take(8) };
        }

        internal static JObject Estimate(int world, int x, int y, int toY, Func<int, FallCell> read,
            Func<int, IEnumerable<FallDebris>> debris = null)
        {
            if (toY < y || toY - y >= MaxClear) throw new ArgumentException("Clear 1 to 64 cells upwards");
            var clearing = new List<FallCell>();
            for (int h = y; h <= toY; h++)
            {
                var cell = read(h);
                if (cell == null) throw new ArgumentException("Expected visible span in active world");
                clearing.Add(cell);
            }
            var loose = new List<FallCell>();
            string roofEnd = "limit";
            for (int i = 1; i <= Scan; i++)
            {
                var cell = read(toY + i);
                if (cell == null) { roofEnd = "unknown"; break; }
                if (!cell.Solid || !cell.Unstable) { roofEnd = cell.Solid ? "solid" : "gap"; break; }
                loose.Add(cell);
            }
            var gap = new List<FallCell>();
            FallCell floor = null;
            string lowerEnd = "limit";
            for (int i = 1; i <= Scan; i++)
            {
                var cell = read(y - i);
                if (cell == null) { lowerEnd = "unknown"; break; }
                if (cell.Solid) { floor = cell; lowerEnd = "solid"; break; }
                gap.Add(cell);
            }
            // 落到现有空段之上时，范围可能回到拟清空区甚至原始落料区。
            object estimate = null;
            if (floor != null && loose.Count > 0)
            {
                int low = floor.Y + 1;
                int high = floor.Y + loose.Count;
                var path = gap.Concat(clearing).Concat(loose).ToList();
                var hit = path.Where(cell => cell.Y >= low && cell.Y <= high).ToList();
                estimate = new { bottomY = low, topY = high, drop = toY + 1 - low,
                    ladderCells = hit.Count(c => c.Ladder), poleCells = hit.Count(c => c.Pole),
                    plannedCells = hit.Count(c => c.Planned), pathLadders = path.Count(c => c.Ladder),
                    pathLiquids = path.Count(c => c.Liquid), landingDebris = LandingDebris(low, loose, debris) };
            }
            return JObject.FromObject(new
            {
                group = "fall_column", world, x, y, toY,
                clearing = new { solids = clearing.Count(c => c.Solid), foundations = clearing.Count(c => c.Foundation),
                    unstable = clearing.Count(c => c.Unstable), digOrders = clearing.Count(c => c.Dig) },
                roofEnd, lowerEnd, partial = roofEnd == "unknown" || roofEnd == "limit" || floor == null,
                unstableCells = loose.Count, massKg = loose.Sum(c => (double)c.Mass),
                materials = loose.GroupBy(c => c.Element).Select(g => new { element = g.Key, cells = g.Count(), massKg = g.Sum(c => (double)c.Mass) }),
                digOrdersAbove = loose.Count(c => c.Dig), floor = Floor(floor), estimate,
                limits = "Visible geometry and exposed element chunks only. Debris is separate from falling mass. No compaction or post-load prediction. Assumes simultaneous clearing, unchanged floor and one solid cell per loose cell. Check intermediate supports, side access, liquids, heat, falling material and actual return routes."
            });
        }
    }
}
