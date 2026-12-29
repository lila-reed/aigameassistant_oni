using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    internal static partial class Habitat
    {
        private static JObject ReadHeat(JObject result, CavityInfo cavity, RoomProber prober, int worldId,
            int x, int y, List<int> sampleCells, int offset, int limit)
        {
            var cache = new Dictionary<int, RoomHeat.Cell>();
            bool local = cavity.NumCells > WholeRoomCellLimit;
            RoomHeat.Cell Sample(int cell)
            {
                if (!Grid.IsValidCell(cell) || !Visible(cell, worldId)) return null;
                if (local && (Math.Abs(cell % Grid.WidthInCells - x) > LocalRadius ||
                              Math.Abs(cell / Grid.WidthInCells - y) > LocalRadius)) return null;
                if (cache.TryGetValue(cell, out var value)) return value;
                var here = prober.GetCavityForCell(cell);
                var row = new RoomHeat.Cell { SameRoom = here == cavity, RoomKey = here };
                if (!row.SameRoom && (here == null || Grid.Solid[cell] || Grid.Foundation[cell]))
                {
                    var building = Grid.Objects[cell, (int)ObjectLayer.Building] ?? Grid.Objects[cell, (int)ObjectLayer.FoundationTile];
                    if (building != null && building.GetComponent<BuildingComplete>() != null &&
                        (Grid.Foundation[cell] || Grid.Solid[cell] || building.GetComponent<Door>() != null))
                        row.Barrier = building.GetComponent<Building>()?.Def?.PrefabID;
                    if (row.Barrier == null && Grid.Solid[cell]) row.Barrier = Grid.Element[cell].id.ToString();
                }
                if (row.Barrier == null && ValidTemperatureCell(cell, worldId))
                {
                    row.Kelvin = Grid.Temperature[cell];
                    row.Element = Grid.Element[cell].id.ToString();
                    row.MassKg = Grid.Mass[cell];
                }
                cache[cell] = row;
                return row;
            }

            var rim = new HashSet<int>();
            result["sides"] = RoomHeat.Sides(sampleCells, Grid.WidthInCells, Sample, rim);
            result["opposingFaces"] = ThermalBands.Read(sampleCells, Grid.WidthInCells, Sample);
            var packets = new List<RoomHeat.Packet>();
            foreach (int cell in sampleCells) AddPipes(packets, cell, "inside");
            foreach (int cell in rim.OrderBy(c => c)) AddPipes(packets, cell, "rim");
            RoomHeat.AddPackets(result, packets, Grid.WidthInCells, offset, limit);
            result["note"] = "按可见格，穿过至多三格实体或门比较两侧环境。rim 是紧邻室内的一层。管包按位置、种类和内容分组，空段单列。inventory 是本组内容物库存，massWeightedK 只按 measuredKg 加权。temperatureOrder 严格比较同格管包、管体和格温，极差为管包减格温。opposingFaces 仅筛两端同向相差至少 8 K 的连续三条以上测线。核对墙材、两端物质与质量，微量气体也能有高温差。温差不代表热流，分组不代表连通。";
            return result;
        }

        private static string PipePrefab(int cell, ObjectLayer layer, ObjectLayer tile, out GameObject pipe)
        {
            pipe = Grid.Objects[cell, (int)layer] ?? Grid.Objects[cell, (int)tile];
            if (pipe == null || pipe.GetComponent<BuildingUnderConstruction>() != null) return null;
            return pipe.GetComponent<Building>()?.Def?.PrefabID;
        }

        private static void AddPipes(List<RoomHeat.Packet> packets, int cell, string zone)
        {
            void AddFluid(ConduitFlow flow, string medium, ObjectLayer layer, ObjectLayer tile)
            {
                if (flow == null || !flow.HasConduit(cell)) return;
                string prefab = PipePrefab(cell, layer, tile, out var pipe);
                if (prefab == null) return;
                var p = new RoomHeat.Packet { Index = cell, Zone = zone, Medium = medium, Prefab = prefab };
                var f = flow.GetContents(cell);
                if (f.mass > 0)
                {
                    p.Kelvin = f.temperature;
                    p.MassKg = f.mass;
                    p.SpecificHeat = ElementLoader.FindElementByHash(f.element)?.specificHeatCapacity;
                    p.Element = f.element.ToString();
                    p.PipeK = pipe.GetComponent<PrimaryElement>()?.Temperature;
                    if (Grid.Mass[cell] > 0f && Grid.Element[cell].id != SimHashes.Vacuum)
                        p.CellK = Grid.Temperature[cell];
                }
                packets.Add(p);
            }
            var game = Game.Instance;
            AddFluid(game.liquidConduitFlow, "liquid", ObjectLayer.LiquidConduit, ObjectLayer.LiquidConduitTile);
            AddFluid(game.gasConduitFlow, "gas", ObjectLayer.GasConduit, ObjectLayer.GasConduitTile);
            var rail = game.solidConduitFlow;
            if (rail == null || !rail.HasConduit(cell)) return;
            string id = PipePrefab(cell, ObjectLayer.SolidConduit, ObjectLayer.SolidConduitTile, out _);
            if (id == null) return;
            var cargo = ReplayGame.SolidCargo(rail, cell);
            var solid = new RoomHeat.Packet { Index = cell, Zone = zone, Medium = "solid", Prefab = id };
            if (cargo != null && cargo.Mass > 0)
            {
                solid.Kelvin = cargo.Temperature;
                solid.MassKg = cargo.Mass;
                solid.SpecificHeat = cargo.Element?.specificHeatCapacity;
                solid.Element = cargo.ElementID.ToString();
            }
            packets.Add(solid);
        }
    }
}
