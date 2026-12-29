using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>绑定或解除都需要显式选择。重选当前坞不触发原生的 StopWorking。</summary>
    internal static class RemoteWorkSelection
    {
        internal static bool Apply<T>(JToken setting, bool paused, int width, int height,
            Func<int, int, T> findDock, Func<T> read, Func<bool> busy, Action<T> write) where T : class
        {
            if (!paused) throw new InvalidOperationException("Pause before changing the Remote Controller.");
            if (!(setting is JObject choice)) throw new ArgumentException("Expected remoteDock {x,y} or {clear:true}");
            T next;
            if (choice.Property("clear") != null)
            {
                McpInput.Only(choice, "clear");
                if (choice["clear"].Type != JTokenType.Boolean || !(bool)choice["clear"])
                    throw new ArgumentException("Only clear:true removes the assignment");
                next = null;
            }
            else
            {
                McpInput.Only(choice, "x", "y");
                int x = McpInput.Int(choice, "x", 0, width - 1);
                int y = McpInput.Int(choice, "y", 0, height - 1);
                next = findDock(x, y) ?? throw new ArgumentException("Expected a visible completed Remote Worker Dock in the active world");
            }

            if (ReferenceEquals(read(), next)) return false;
            if (busy()) throw new InvalidOperationException("Let the current remote errand finish before switching the dock.");
            write(next);
            if (!ReferenceEquals(read(), next))
                throw new InvalidOperationException("Remote Controller did not confirm the assignment. Re-read both ends before making another change.");
            return true;
        }
    }

    /// <summary>按作业坞到工作点的同层走道检查支撑和两格净空。不能代替接单与寻路结果。</summary>
    internal static class RemoteWorkPath
    {
        internal static bool CountRegistration(System.Collections.Generic.Dictionary<(int, int), JObject> seen,
            int building, int workCell, out JObject row)
        {
            var key = (building, workCell);
            if (seen.TryGetValue(key, out row))
            {
                row["registrations"] = (int)row["registrations"] + 1;
                return false;
            }
            row = new JObject { ["registrations"] = 1 };
            seen.Add(key, row);
            return true;
        }

        internal static JObject Inspect(int dockX, int dockY, int workX, int workY, int range,
            Func<int, int, bool> visible, Func<int, int, bool> solid, Func<int, int, bool> foundation)
        {
            int dx = workX - dockX;
            var row = new JObject { ["dx"] = dx, ["sameLevel"] = dockY == workY };
            if (dockY != workY || Math.Abs(dx) > range)
            {
                row["corridor"] = "outOfRange";
                return row;
            }
            for (int i = 0; i <= Math.Abs(dx); i++)
            {
                int x = dockX + Math.Sign(dx) * i;
                if (!visible(x, dockY) || !visible(x, dockY + 1) || !visible(x, dockY - 1))
                {
                    row["corridor"] = "unknown";
                    return row;
                }
                string reason = solid(x, dockY) ? "feetBlocked" : solid(x, dockY + 1) ? "headBlocked" :
                    !foundation(x, dockY - 1) && !solid(x, dockY - 1) ? "noFloor" : null;
                if (reason != null)
                {
                    row["corridor"] = reason;
                    row["firstIssueX"] = x;
                    return row;
                }
            }
            row["corridor"] = "clear";
            return row;
        }
    }
}
