using System;
using System.Collections.Generic;
using System.Linq;

namespace Lila.OniMcp
{
    /// <summary>Pure session ledger for actual metal-refinery product entities.</summary>
    internal sealed class RefineryOutputLedger
    {
        internal sealed class Row
        {
            internal int World, BuildingId, X, Y;
            internal string Prefab, Element;
            internal double Kg;
        }

        private readonly Dictionary<string, Row> rows = new Dictionary<string, Row>(StringComparer.Ordinal);
        private readonly HashSet<int> incompleteWorlds = new HashSet<int>();
        private bool unknownCoverage;
        private int faults;
        private string lastFault;

        internal int Faults { get { return faults; } }
        internal string LastFault { get { return lastFault; } }

        internal bool Record(int world, int buildingId, int x, int y, string prefab, string element,
            double massKg, bool visible)
        {
            if (!String.Equals(prefab, "MetalRefinery", StringComparison.Ordinal) ||
                (!String.Equals(element, "Steel", StringComparison.Ordinal) && !String.Equals(element, "Iron", StringComparison.Ordinal)))
                return false;
            if (world < 0 || buildingId <= 0 || x < 0 || y < 0)
            {
                Fault(world, "MetalRefinery product has no valid source identity or cell");
                return false;
            }
            if (!visible)
            {
                incompleteWorlds.Add(world);
                return false;
            }
            if (Double.IsNaN(massKg) || Double.IsInfinity(massKg) || massKg <= 0d)
            {
                Fault(world, "MetalRefinery product has invalid actual mass");
                return false;
            }
            string key = world + "|" + buildingId + "|" + element;
            Row row;
            if (!rows.TryGetValue(key, out row))
            {
                row = new Row { World = world, BuildingId = buildingId, X = x, Y = y, Prefab = prefab, Element = element, Kg = 0d };
                rows.Add(key, row);
            }
            row.X = x;
            row.Y = y;
            row.Kg += massKg;
            return true;
        }

        internal void Fault(int world, string reason)
        {
            faults++;
            lastFault = String.IsNullOrWhiteSpace(reason) ? "refinery product accounting fault" : reason;
            if (world < 0) unknownCoverage = true;
            else incompleteWorlds.Add(world);
        }

        internal bool CoverageComplete(int? world)
        {
            if (unknownCoverage) return false;
            if (world.HasValue) return !incompleteWorlds.Contains(world.Value);
            return incompleteWorlds.Count == 0;
        }

        internal IEnumerable<Row> ReadRows(int? world)
        {
            return rows.Values.Where(row => !world.HasValue || row.World == world.Value)
                .OrderBy(row => row.World).ThenBy(row => row.BuildingId).ThenBy(row => row.Element, StringComparer.Ordinal).ToArray();
        }

        internal void Reset()
        {
            rows.Clear();
            incompleteWorlds.Clear();
            unknownCoverage = false;
            faults = 0;
            lastFault = null;
        }
    }
}
