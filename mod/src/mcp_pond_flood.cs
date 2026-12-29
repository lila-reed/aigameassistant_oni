using System;
using System.Collections.Generic;

namespace Lila.OniMcp
{
    /// <summary>在本次可见格上从探杆尖端扩展。未知格不是池壁，找到的正路径不受另一个方向截断的影响。</summary>
    internal sealed class PondFlood
    {
        internal readonly HashSet<int> Cells = new HashSet<int>();
        internal readonly List<int> Path = new List<int>();
        internal bool? StartNavigable { get; private set; }
        internal bool? EndNavigable { get; private set; }
        internal bool? Connected { get; private set; }
        internal bool UnknownEdge { get; private set; }
        internal bool LimitReached { get; private set; }
        internal bool Complete => StartNavigable == true && !UnknownEdge && !LimitReached;

        internal static PondFlood Explore(int width, int height, int start, int? end, Func<int, bool?> navigable, int limit)
        {
            if (width < 1 || height < 1 || (long)width * height > int.MaxValue || limit < 1)
                throw new ArgumentOutOfRangeException();
            int size = width * height;
            if (start < 0 || start >= size || end < 0 || end >= size) throw new ArgumentOutOfRangeException();
            if (navigable == null) throw new ArgumentNullException(nameof(navigable));
            var result = new PondFlood();
            var parents = new Dictionary<int, int>();
            var tested = new HashSet<int>();
            var pending = new Queue<int>();

            void Visit(int cell, int previous)
            {
                if (!tested.Add(cell)) return;
                bool? pass = navigable(cell);
                if (cell == start) result.StartNavigable = pass;
                if (cell == end) result.EndNavigable = pass;
                if (!pass.HasValue) result.UnknownEdge = true;
                if (pass != true) return;
                if (result.Cells.Count >= limit)
                {
                    result.LimitReached = true;
                    return;
                }
                parents[cell] = previous;
                result.Cells.Add(cell);
                pending.Enqueue(cell);
            }

            Visit(start, -1);
            while (pending.Count != 0)
            {
                int cell = pending.Dequeue();
                if (cell % width != 0) Visit(cell - 1, cell);
                if (cell % width < width - 1) Visit(cell + 1, cell);
                if (cell >= width) Visit(cell - width, cell);
                if (cell < size - width) Visit(cell + width, cell);
            }
            if (!end.HasValue) return result;
            if (!tested.Contains(end.Value)) result.EndNavigable = navigable(end.Value);
            if (result.Cells.Contains(end.Value))
            {
                result.Connected = true;
                for (int cell = end.Value; cell != -1; cell = parents[cell]) result.Path.Add(cell);
                result.Path.Reverse();
            }
            else if (result.StartNavigable == false || result.EndNavigable == false || result.Complete)
                result.Connected = false;
            return result;
        }
    }
}
