using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>原生池区扩展用的单格判定会读上方一格。与鱼当前所属池区的缓存分开报告。</summary>
    internal static class FishWater
    {
        internal static bool? Navigable(int cell, int world)
        {
            if (!Grid.IsValidCell(cell) || !Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world) return false;
            if (!Grid.IsVisible(cell)) return null;
            if (!Grid.Element[cell].IsLiquid) return false;
            int above = Grid.CellAbove(cell);
            if (!Grid.IsValidCell(above) || !Grid.IsWorldValidCell(above) ||
                Grid.WorldIdx[above] != world || !Grid.IsVisible(above)) return null;
            return Grid.IsNavigatableLiquid(cell);
        }

        internal static void DescribeLiquid(JObject row, int cell)
        {
            if (!Grid.IsValidCell(cell) || !Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || !Grid.Element[cell].IsLiquid) return;
            bool? value = Navigable(cell, Grid.WorldIdx[cell]);
            if (value.HasValue) row["navigableLiquid"] = value.Value;
        }

        internal static void DescribeFish(JObject row, int cell, int world)
        {
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell)) return;
            var sample = new JObject
            {
                ["element"] = Grid.Element[cell].id.ToString(),
                ["massKg"] = Grid.Mass[cell],
                ["liquid"] = Grid.Element[cell].IsLiquid
            };
            DescribeLiquid(sample, cell);
            row["pondCell"] = sample;
        }
    }
}
