using System;
using System.Collections.Generic;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只对明确选中的可见列计量。请求成为水滴和提交回网格是两件事。</summary>
    internal static class DropletMeter
    {
        private const int Capacity = 16;
        private const double LifetimeSeconds = 7200d;
        private static readonly List<Site> sites = new List<Site>();
        private static bool installed;
        private static string fault;

        private sealed class Site
        {
            internal int World, X, Bottom, Top, ElementIndex;
            internal double Start, Access;
            internal readonly string Id = Guid.NewGuid().ToString("N");
            internal readonly DropletCounter Requested = new DropletCounter();
            internal readonly DropletCounter Submitted = new DropletCounter();
        }

        internal static void Reset() => sites.Clear();

        // 只钩 Vector2 重载，避免整数坐标的转发被重复累计。仅统计原生落液发起的回填消息。
        internal static void Install()
        {
            if (installed || fault != null) return;
            try
            {
                var add = AccessTools.Method(typeof(FallingWater), "AddParticle", new[] {
                    typeof(Vector2), typeof(ushort), typeof(float), typeof(float), typeof(byte), typeof(int),
                    typeof(bool), typeof(bool), typeof(bool), typeof(bool) });
                var submit = AccessTools.Method(typeof(SimMessages), "AddRemoveSubstance", new[] {
                    typeof(int), typeof(ushort), typeof(CellAddRemoveSubstanceEvent), typeof(float), typeof(float),
                    typeof(byte), typeof(int), typeof(bool), typeof(int) });
                if (add == null || submit == null) throw new MissingMethodException("FallingWater");
                var h = new Harmony("Lila.OniMcp.DropletMeter");
                h.Patch(add, prefix: new HarmonyMethod(AccessTools.Method(typeof(DropletMeter), nameof(BeforeAdd))));
                h.Patch(submit, postfix: new HarmonyMethod(AccessTools.Method(typeof(DropletMeter), nameof(AfterSubmit))));
                installed = true;
            }
            catch (Exception e) { Disable(e); }
        }

        private static void Disable(Exception e)
        {
            fault = e.GetType().Name;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] droplet_meter disabled: " + fault);
        }

        private static void BeforeAdd(Vector2 __0, ushort __1, float __2, float __3)
        {
            if (sites.Count == 0) return;
            try { Record(Grid.PosToCell(__0), __1, __2, __3, true); }
            catch (Exception e) { Disable(e); }
        }

        private static void AfterSubmit(int __0, ushort __1, CellAddRemoveSubstanceEvent __2, float __3, float __4, bool __runOriginal)
        {
            if (sites.Count == 0 || !__runOriginal || __2 == null) return;
            try
            {
                if (!ReferenceEquals(__2, CellEventLogger.Instance?.FallingWaterAddToSim)) return;
                Record(__0, __1, __3, __4, false);
            }
            catch (Exception e) { Disable(e); }
        }

        private static bool Visible(int cell, int world) =>
            Grid.IsValidCell(cell) && Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell] == world && Grid.IsVisible(cell);

        private static bool Current(Site site, double now) => now >= site.Access && now - site.Access <= LifetimeSeconds;

        private static void Record(int cell, int element, float kg, float temperatureK, bool requested)
        {
            var clock = GameClock.Instance;
            if (clock == null || Game.Instance == null) { Reset(); return; }
            if (!Grid.IsValidCell(cell)) return;
            int x = cell % Grid.WidthInCells, y = cell / Grid.WidthInCells;
            double now = clock.GetTimeAsDouble();
            for (int i = sites.Count - 1; i >= 0; --i)
            {
                var site = sites[i];
                if (!Current(site, now)) { sites.RemoveAt(i); continue; }
                if (site.ElementIndex != element || site.X != x || y < site.Bottom || y > site.Top) continue;
                if (!Visible(cell, site.World)) { sites.RemoveAt(i); continue; }
                (requested ? site.Requested : site.Submitted).Include(now, y, kg, temperatureK);
            }
        }

        private static JObject InFlight(MovingFluids reader, string element)
        {
            var snapshot = reader.Result();
            double mass = 0, kgK = 0;
            bool thermal = true;
            int groups = 0;
            foreach (JObject row in (JArray)snapshot["items"])
            {
                if ((string)row["kind"] != "falling" || (string)row["element"] != element) continue;
                double kg = (double)row["massKg"];
                groups++;
                mass += kg;
                double? k = (double?)row["temperatureK"];
                if (k > 0) kgK += kg * k.Value;
                else thermal = false;
            }
            bool complete = (bool)snapshot["complete"];
            return new JObject {
                ["complete"] = complete, ["groups"] = groups, ["massKg"] = mass,
                ["massKgK"] = complete && thermal ? new JValue(kgK) : JValue.CreateNull(),
                ["temperatureK"] = complete && thermal && mass > 0 ? new JValue(kgK / mass) : JValue.CreateNull()
            };
        }

        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "toY", "element");
            int world = McpInput.Int(query, "world", 0, 254);
            var cluster = ClusterManager.Instance;
            if (cluster == null || cluster.activeWorld == null || cluster.GetWorld(world) != cluster.activeWorld)
                throw new ArgumentException("droplet_meter 仅查询当前活动世界");
            if (!installed || fault != null || FallingWater.instance == null || CellEventLogger.Instance?.FallingWaterAddToSim == null)
                throw new InvalidOperationException("droplet_meter unavailable: " + (fault ?? "missing endpoint"));
            int x = McpInput.Int(query, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(query, "y", 0, Grid.HeightInCells - 1);
            int top = McpInput.Int(query, "toY", y, Math.Min(Grid.HeightInCells - 1, y + 127));
            string name = McpInput.Text(query, "element");
            var element = ElementLoader.elements.Find(e => e != null && e.IsLiquid && e.id.ToString() == name);
            if (element == null) throw new ArgumentException("droplet_meter 需要液体内部名，例如 Water");
            var reader = new MovingFluids();
            for (int cy = y; cy <= top; cy++)
            {
                int c = Grid.XYToCell(x, cy);
                if (!Visible(c, world)) throw new ArgumentException("droplet_meter 整段必须在同一世界且已揭示");
                reader.ReadVisible(c, x, cy);
            }
            var inventory = InFlight(reader, name);
            double now = GameClock.Instance.GetTimeAsDouble();
            sites.RemoveAll(s => !Current(s, now));
            var site = sites.Find(s => s.World == world && s.X == x && s.Bottom == y && s.Top == top && s.ElementIndex == element.idx);
            bool fresh = site == null;
            bool evicted = fresh && sites.Count >= Capacity;
            if (fresh)
            {
                if (evicted) sites.RemoveAt(0);
                site = new Site { World = world, X = x, Bottom = y, Top = top, ElementIndex = element.idx, Start = now };
            }
            else sites.Remove(site);
            site.Access = now;
            sites.Add(site);
            return new JObject {
                ["group"] = "droplet_meter", ["world"] = world, ["x"] = x, ["y"] = y, ["toY"] = top, ["element"] = name,
                ["meterId"] = site.Id, ["newMeter"] = fresh, ["siteCapacity"] = Capacity,
                ["activeSites"] = sites.Count, ["evicted"] = evicted, ["gameSeconds"] = now, ["startGameSeconds"] = site.Start,
                ["requested"] = site.Requested.Result(), ["submitted"] = site.Submitted.Result(), ["inFlight"] = inventory
            };
        }
    }
}
