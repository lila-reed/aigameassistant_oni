using System;

namespace Lila.OniMcp
{
    /// <summary>只报告原生已显示的埋藏物标记，不读取被埋物品数据。</summary>
    internal static class BuriedMarkers
    {
        /// <summary>目标是已揭示、当前可见的天然实心格，并且原生埋藏物可视组件正在标记该格。</summary>
        internal static bool HasMarker(int cell)
        {
            // 原生 Grid.Reveal 更新 Visible。VisMasks.Revealed 是另一个标志，不能替代当前可见度。
            if (!Grid.IsWorldValidCell(cell) || Grid.Visible[cell] == 0 || !Grid.IsVisible(cell)) return false;
            if (!Grid.Solid[cell] || Grid.Foundation[cell]) return false;
            if (Grid.Objects[cell, (int)ObjectLayer.Building] != null ||
                Grid.Objects[cell, (int)ObjectLayer.FoundationTile] != null) return false;

            Game game = Game.Instance;
            if (game == null) throw new InvalidOperationException("Game is unavailable; buried marker visibility cannot be checked");
            EntombedItemVisualizer visualizer = game.GetComponent<EntombedItemVisualizer>();
            if (visualizer == null) throw new InvalidOperationException("Native entombed item visualizer is unavailable");
            return visualizer.IsEntombedItem(cell);
        }
    }
}
