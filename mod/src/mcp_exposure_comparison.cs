using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按值保存两次读数，比较同一批动物外温变化中的格温和站位影响。</summary>
    internal sealed class ExposureFrame
    {
        private sealed class CellSample
        {
            internal readonly string Element;
            internal readonly double TemperatureK;
            internal CellSample(string element, double temperatureK) { Element = element; TemperatureK = temperatureK; }
        }

        private sealed class AnimalSample
        {
            internal readonly int Id;
            internal readonly int SessionObjectId;
            internal readonly string Species;
            internal readonly double BodyK;
            internal readonly double ExternalK;
            internal readonly int[] Cells;

            internal AnimalSample(int id, int sessionObjectId, string species, double bodyK, double externalK, int[] cells)
            {
                Id = id; SessionObjectId = sessionObjectId; Species = species;
                BodyK = bodyK; ExternalK = externalK;
                Cells = cells == null ? null : (int[])cells.Clone();
            }
        }

        private readonly Dictionary<int, CellSample> cells = new Dictionary<int, CellSample>();
        private readonly List<AnimalSample> animals = new List<AnimalSample>();

        internal double GameSeconds { get; }

        internal ExposureFrame(double gameSeconds) { GameSeconds = gameSeconds; }

        /// <summary>添加调用方已确认可见、在本房且非真空的有效温度格。坐标重复时保留首次样本。</summary>
        internal void AddCell(int cell, string element, float temperatureK)
        {
            if (cell < 0 || string.IsNullOrWhiteSpace(element) || element == "Void" || string.Equals(element, "Vacuum", StringComparison.OrdinalIgnoreCase) ||
                !ValidTemperature(temperatureK) || cells.ContainsKey(cell)) return;
            cells.Add(cell, new CellSample(element, temperatureK));
        }

        /// <summary>只缓存成年动物的原生值。占地缺失时保留计数，但不参与对照。</summary>
        internal void AddAnimal(int id, int sessionObjectId, string species, float bodyK, float externalK, int[] cells)
        {
            if (string.IsNullOrWhiteSpace(species)) return;
            animals.Add(new AnimalSample(id, sessionObjectId, species, bodyK, externalK, cells));
        }

        /// <summary>this 是较早帧。时间倒退、相等或非有限时没有可比较结果。</summary>
        internal JObject Compare(ExposureFrame later)
        {
            if (later == null || !ValidTime(GameSeconds) || !ValidTime(later.GameSeconds) || later.GameSeconds <= GameSeconds)
                return null;
            double elapsed = later.GameSeconds - GameSeconds;
            if (!ValidTime(elapsed) || elapsed <= 0d) return null;

            int commonCells = 0;
            double fixedDelta = 0d;
            foreach (var pair in cells)
            {
                CellSample next;
                if (later.cells.TryGetValue(pair.Key, out next) &&
                    string.Equals(pair.Value.Element, next.Element, StringComparison.Ordinal))
                {
                    commonCells++;
                    fixedDelta += next.TemperatureK - pair.Value.TemperatureK;
                }
            }

            var rows = new JArray();
            foreach (string species in animals.Select(a => a.Species).Concat(later.animals.Select(a => a.Species))
                .Distinct(StringComparer.Ordinal).OrderBy(s => s, StringComparer.Ordinal))
            {
                var before = animals.Where(a => a.Species == species).ToArray();
                var after = later.animals.Where(a => a.Species == species).ToArray();
                var oldByKey = UniqueIdentities(before);
                var newByKey = UniqueIdentities(after);
                int matched = oldByKey.Keys.Count(newByKey.ContainsKey);
                var usable = new List<Measurement>();
                foreach (var key in oldByKey.Keys.OrderBy(k => k.Id).ThenBy(k => k.SessionObjectId))
                {
                    AnimalSample next;
                    if (newByKey.TryGetValue(key, out next))
                    {
                        Measurement sample;
                        if (TryMeasure(oldByKey[key], next, later, out sample)) usable.Add(sample);
                    }
                }

                var row = new JObject {
                    ["speciesId"] = species, ["before"] = before.Length, ["after"] = after.Length,
                    ["matched"] = matched, ["usable"] = usable.Count
                };
                if (usable.Count > 0)
                {
                    row["mean"] = Summary(usable, false);
                    row["median"] = Summary(usable, true);
                }
                rows.Add(row);
            }

            var result = new JObject {
                ["seconds"] = elapsed,
                ["commonCells"] = commonCells,
                ["species"] = rows
            };
            result["fixedMeanDeltaK"] = commonCells == 0 ? JValue.CreateNull() : new JValue(fixedDelta / commonCells);
            return result;
        }

        private struct Identity : IEquatable<Identity>
        {
            internal readonly int Id;
            internal readonly int SessionObjectId;
            internal Identity(int id, int sessionObjectId) { Id = id; SessionObjectId = sessionObjectId; }
            public bool Equals(Identity other) { return Id == other.Id && SessionObjectId == other.SessionObjectId; }
            public override bool Equals(object obj) { return obj is Identity && Equals((Identity)obj); }
            public override int GetHashCode() { unchecked { return (Id * 397) ^ SessionObjectId; } }
        }

        private sealed class Measurement
        {
            internal double OldK, NewK, OldPositionsNowK, NewPositionsBeforeK;
            internal double OldBodyK, NewBodyK;
        }

        private static Dictionary<Identity, AnimalSample> UniqueIdentities(IEnumerable<AnimalSample> source)
        {
            var groups = source.Where(a => a.Id > 0 && a.SessionObjectId != 0)
                .GroupBy(a => new Identity(a.Id, a.SessionObjectId));
            return groups.Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => g.First());
        }

        private bool TryMeasure(AnimalSample oldAnimal, AnimalSample newAnimal, ExposureFrame later, out Measurement result)
        {
            result = null;
            if (!ValidTemperature(oldAnimal.BodyK) || !ValidTemperature(newAnimal.BodyK) ||
                !ValidTemperature(oldAnimal.ExternalK) || !ValidTemperature(newAnimal.ExternalK) ||
                oldAnimal.Cells == null || newAnimal.Cells == null || oldAnimal.Cells.Length == 0 || oldAnimal.Cells.Length != newAnimal.Cells.Length ||
                oldAnimal.Cells.Distinct().Count() != oldAnimal.Cells.Length || newAnimal.Cells.Distinct().Count() != newAnimal.Cells.Length)
                return false;

            double a, b, c, d;
            if (!MeanCells(oldAnimal.Cells, this, out a) || !MeanCells(oldAnimal.Cells, later, out b) ||
                !MeanCells(newAnimal.Cells, this, out c) || !MeanCells(newAnimal.Cells, later, out d) ||
                !SameElements(oldAnimal.Cells, this, later) || !SameElements(newAnimal.Cells, this, later)) return false;
            if (Math.Abs(a - oldAnimal.ExternalK) > 0.002d || Math.Abs(d - newAnimal.ExternalK) > 0.002d) return false;
            result = new Measurement {
                OldK = a, NewK = d,
                OldPositionsNowK = b, NewPositionsBeforeK = c,
                OldBodyK = oldAnimal.BodyK, NewBodyK = newAnimal.BodyK
            };
            return true;
        }

        private static bool MeanCells(IEnumerable<int> positions, ExposureFrame frame, out double mean)
        {
            mean = 0d;
            double total = 0d;
            int count = 0;
            foreach (int position in positions)
            {
                CellSample sample;
                if (!frame.cells.TryGetValue(position, out sample)) return false;
                total += sample.TemperatureK;
                count++;
            }
            if (count == 0) return false;
            mean = total / count;
            return true;
        }

        private static bool SameElements(IEnumerable<int> positions, ExposureFrame before, ExposureFrame after)
        {
            foreach (int position in positions)
            {
                CellSample oldCell, newCell;
                if (!before.cells.TryGetValue(position, out oldCell) || !after.cells.TryGetValue(position, out newCell) ||
                    !string.Equals(oldCell.Element, newCell.Element, StringComparison.Ordinal)) return false;
            }
            return true;
        }

        private static JObject Summary(List<Measurement> samples, bool median)
        {
            Func<Measurement, double> old = s => s.OldK;
            Func<Measurement, double> next = s => s.NewK;
            Func<Measurement, double> oldPositionNow = s => s.OldPositionsNowK;
            Func<Measurement, double> newPositionBefore = s => s.NewPositionsBeforeK;
            double a = Statistic(samples, old, median), d = Statistic(samples, next, median);
            double b = Statistic(samples, oldPositionNow, median), c = Statistic(samples, newPositionBefore, median);
            return new JObject {
                ["oldK"] = a, ["newK"] = d,
                ["oldPositionsNowK"] = b, ["newPositionsBeforeK"] = c,
                ["fieldDeltaK"] = ((b - a) + (d - c)) / 2d,
                ["positionDeltaK"] = ((c - a) + (d - b)) / 2d,
                ["bodyDeltaK"] = Statistic(samples, s => s.NewBodyK, median) - Statistic(samples, s => s.OldBodyK, median)
            };
        }

        private static double Statistic(List<Measurement> samples, Func<Measurement, double> select, bool median)
        {
            if (!median) return samples.Average(select);
            var values = samples.Select(select).OrderBy(v => v).ToArray();
            int middle = values.Length / 2;
            return values.Length % 2 == 0 ? (values[middle - 1] + values[middle]) / 2d : values[middle];
        }

        private static bool ValidTime(double value) { return !double.IsNaN(value) && !double.IsInfinity(value) && value >= 0d; }
        private static bool ValidTemperature(double value) { return !double.IsNaN(value) && !double.IsInfinity(value) && value > 0d; }
    }
}
