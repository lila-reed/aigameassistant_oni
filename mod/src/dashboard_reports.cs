using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using Type = ReportManager.ReportType;
using Entry = ReportManager.ReportEntry;

namespace Lila.OniMcp
{
    /// <summary>只读取已封账的原生日报。day 已是界面周期，GetEntry 会创建缺失的条目，不能用于这里。</summary>
    internal static class DashboardReports
    {
        private static readonly Dictionary<Type, string> timeFields = new Dictionary<Type, string> {
            [Type.WorkTime] = "workSeconds", [Type.TravelTime] = "travelSeconds",
            [Type.PersonalTime] = "restSeconds", [Type.IdleTime] = "idleSeconds"
        };

        private static JObject Times() => new JObject {
            ["workSeconds"] = 0, ["travelSeconds"] = 0, ["restSeconds"] = 0, ["idleSeconds"] = 0
        };

        internal static JObject Read(int? cycle)
        {
            var days = ReportManager.Instance?.reports;
            var cycles = new JArray();
            var result = new JObject { ["cycles"] = cycles, ["report"] = null };
            if (days == null) return result;
            int current = GameUtil.GetCurrentCycle();
            ReportManager.DailyReport chosen = null;
            for (int i = days.Count - 1; i >= 0; --i)
            {
                var day = days[i];
                if (day == null || day.day < 1 || day.day >= current) continue;
                cycles.Add(day.day);
                if (chosen == null && (!cycle.HasValue || day.day == cycle.Value)) chosen = day;
            }
            if (chosen?.reportEntries == null) return result;
            var report = Times();
            report["cycle"] = chosen.day;
            var people = new Dictionary<string, JObject>();
            foreach (Entry entry in chosen.reportEntries)
            {
                if (entry == null) continue;
                switch (entry.reportType)
                {
                    case Type.CaloriesCreated:
                        report["foodProducedKcal"] = entry.Positive / 1000d;
                        report["foodConsumedKcal"] = Math.Abs(entry.Negative) / 1000d;
                        break;
                    case Type.EnergyCreated:
                        report["powerProducedJ"] = entry.Positive;
                        report["powerConsumedJ"] = Math.Abs(entry.Negative);
                        break;
                    case Type.EnergyWasted:
                        report["powerWastedJ"] = Math.Abs(entry.Negative);
                        break;
                    default:
                        if (!timeFields.TryGetValue(entry.reportType, out var field)) break;
                        report[field] = entry.Positive;
                        // 直接读当日的复制人条目，避免将今天新来的复制人列入旧报告。
                        for (int i = 0; i < entry.contextEntries.Count; i++)
                        {
                            var part = entry.contextEntries[i];
                            if (part == null || string.IsNullOrEmpty(part.context)) continue;
                            string key = part.contextId == 0 ? "name:" + part.context : "id:" + part.contextId;
                            if (!people.TryGetValue(key, out var row))
                            {
                                people.Add(key, row = Times());
                                row["name"] = STRINGS.UI.StripLinkFormatting(part.context);
                            }
                            row[field] = (double)row[field] + part.Positive;
                        }
                        break;
                }
            }
            report["crew"] = new JArray(people.Values);
            result["report"] = report;
            return result;
        }
    }
}
