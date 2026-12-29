using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>全局管表容量与最近访问顺序。时间戳相同的访问仍按查询先后排序。</summary>
    internal static class PipeSiteCapacity
    {
        internal const int Maximum = 64;
        internal const double LifetimeSeconds = 7200d;

        internal static long Touch(ref long sequence)
        {
            if (sequence == long.MaxValue) throw new InvalidOperationException("管表访问序号耗尽");
            return ++sequence;
        }

        internal static int OldestIndex<T>(IList<T> sites, Func<T, long> accessOrder)
        {
            if (sites == null) throw new ArgumentNullException(nameof(sites));
            if (accessOrder == null) throw new ArgumentNullException(nameof(accessOrder));
            if (sites.Count == 0) throw new ArgumentException("没有可淘汰的管表", nameof(sites));
            int oldest = 0;
            for (int i = 1; i < sites.Count; i++)
                if (accessOrder(sites[i]) < accessOrder(sites[oldest])) oldest = i;
            return oldest;
        }

        internal static JObject AddStatus(JObject row, int activeSites, bool evicted)
        {
            if (row == null) throw new ArgumentNullException(nameof(row));
            row["siteCapacity"] = Maximum;
            row["activeSites"] = activeSites;
            row["evicted"] = evicted;
            return row;
        }
    }
}
