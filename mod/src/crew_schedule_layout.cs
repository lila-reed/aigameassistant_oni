using System;
using System.Collections.Generic;
using System.Linq;

namespace Lila.OniMcp
{
    /// <summary>Pure 24-hour default-layout transformation for travel-aware schedule extensions.</summary>
    internal static class CrewScheduleLayout
    {
        /// <summary>生成以睡眠开始时刻为基准的均匀轮班，每班休闲紧接在睡眠之前。</summary>
        internal static string[][] BuildPlan(int shifts, int firstSleep, int sleepBlocks, int recreationBlocks)
        {
            if (shifts != 4 && shifts != 6 && shifts != 8) throw new ArgumentOutOfRangeException(nameof(shifts));
            if (firstSleep < 0 || firstSleep > 23) throw new ArgumentOutOfRangeException(nameof(firstSleep));
            if (sleepBlocks < 2 || sleepBlocks > 8) throw new ArgumentOutOfRangeException(nameof(sleepBlocks));
            if (recreationBlocks < 2 || recreationBlocks > 8 || sleepBlocks + recreationBlocks >= 24)
                throw new ArgumentOutOfRangeException(nameof(recreationBlocks));
            return Enumerable.Range(0, shifts).Select(shift => {
                int sleepStart = (firstSleep + shift * (24 / shifts)) % 24;
                var blocks = Enumerable.Repeat("Worktime", 24).ToArray();
                for (int i = 1; i <= recreationBlocks; i++) blocks[(sleepStart - i + 24) % 24] = "Recreation";
                for (int i = 0; i < sleepBlocks; i++) blocks[(sleepStart + i) % 24] = "Sleep";
                return blocks;
            }).ToArray();
        }

        internal static bool TryTaggedOrigin(string name, string prefix, out string signature)
        {
            signature = null;
            if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(prefix) || !name.StartsWith(prefix, StringComparison.Ordinal) || !name.EndsWith("]", StringComparison.Ordinal))
                return false;
            var parts = name.Substring(prefix.Length, name.Length - prefix.Length - 1).Split(':');
            if (parts.Length != 2 && parts.Length != 4) return false;
            if (parts[0].Length != 8 || !parts[0].All(Uri.IsHexDigit) || parts[1].Length != 2 || !parts[1].All(char.IsDigit) ||
                !int.TryParse(parts[1], out int offset) || offset < 0 || offset > 23) return false;
            if (parts.Length == 4 && (!ValidBlockTag(parts[2], 'R', '2') || !ValidBlockTag(parts[3], 'S', '3'))) return false;
            signature = parts[0];
            return true;
        }

        private static bool ValidBlockTag(string tag, char prefix, char minimum)
        {
            return tag.Length == 2 && tag[0] == prefix && tag[1] >= minimum && tag[1] <= '8';
        }

        internal static string[] ExpandAndRotate(IReadOnlyList<string> source, int offset, int recreationBlocks, int sleepBlocks)
        {
            if (source == null || source.Count != 24) throw new ArgumentException("Extended schedules require one 24-block source day");
            if (offset < 0 || offset > 23) throw new ArgumentOutOfRangeException(nameof(offset));
            if (recreationBlocks < 2 || recreationBlocks > 8) throw new ArgumentOutOfRangeException(nameof(recreationBlocks));
            if (sleepBlocks < 3 || sleepBlocks > 8) throw new ArgumentOutOfRangeException(nameof(sleepBlocks));

            const string hygiene = "Hygene", work = "Worktime", recreation = "Recreation", sleep = "Sleep";
            if (string.IsNullOrEmpty(hygiene) || string.IsNullOrEmpty(work) || string.IsNullOrEmpty(recreation) || string.IsNullOrEmpty(sleep) ||
                source[0] != hygiene || source[1] != work || source[19] != recreation || source[21] != sleep ||
                !Enumerable.Range(1, 18).All(i => source[i] == work) || source[19] != recreation || source[20] != recreation ||
                source[21] != sleep || source[22] != sleep || source[23] != sleep)
                throw new ArgumentException("Extended schedules require the unchanged 18-work, 2-recreation, 3-sleep default day");

            // Keep the native sleep-start block at 21. Extra recreation grows earlier and
            // extra sleep grows after midnight. Hygiene moves to the first free block after sleep.
            var expanded = Enumerable.Repeat(work, 24).ToArray();
            int sleepStart = 21;
            int recreationStart = sleepStart - recreationBlocks;
            for (int i = 0; i < recreationBlocks; i++) expanded[recreationStart + i] = recreation;
            for (int i = 0; i < sleepBlocks; i++) expanded[(sleepStart + i) % 24] = sleep;
            expanded[(sleepStart + sleepBlocks) % 24] = hygiene;

            return Enumerable.Range(0, 24)
                .Select(i => expanded[(i - offset + 24) % 24])
                .ToArray();
        }
    }
}
