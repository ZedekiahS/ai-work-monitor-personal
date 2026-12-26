// Read only Claude's plan indicators. Never focus a window, send input or return UI text.
using System;
using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows.Automation;

internal static class ClaudeMeter {
    static Condition Named(string zh, string en) {
        return new OrCondition(new PropertyCondition(AutomationElement.NameProperty, zh),
                               new PropertyCondition(AutomationElement.NameProperty, en));
    }

    static string Meter(AutomationElement panel, string zh, string en) {
        var match = panel.FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ProgressBar), Named(zh, en)));
        object pattern;
        if (match == null || !match.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern)) return "null";
        var range = ((RangeValuePattern)pattern).Current;
        if (range.Minimum != 0 || range.Maximum != 100 || !(range.Value >= 0 && range.Value <= 100)) return "null";
        return range.Value.ToString(CultureInfo.InvariantCulture);
    }

    static string Read(AutomationElement window) {
        var panel = window.FindFirst(TreeScope.Descendants, Named("使用限额", "Usage limits"));
        if (panel != null) {
            var five = Meter(panel, "5 小时限额", "5-hour limit");
            var week = Meter(panel, "每周 · 所有模型", "Weekly · All models");
            if (five != "null" || week != "null") return "{\"fh\":" + five + ",\"sd\":" + week + "}";
        }
        // A collapsed sidebar can expose just the current five-hour limit.
        var buttons = window.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        foreach (AutomationElement button in buttons) {
            var match = Regex.Match(button.Current.Name, @"^用量：5 小时限额的 (\d{1,3})%[、，]");
            if (match.Success) return "{\"fh\":" + match.Groups[1].Value + "}";
        }
        return null;
    }

    static int Main() {
        try {
            string result = null;
            foreach (var process in Process.GetProcessesByName("Claude")) {
                var handle = process.MainWindowHandle;
                if (handle == IntPtr.Zero) continue;
                var window = AutomationElement.FromHandle(handle);
                if (window.Current.ProcessId != process.Id) continue;
                foreach (AutomationElement sidebar in window.FindAll(TreeScope.Descendants, Named("侧边栏", "Sidebar"))) {
                    var meters = Read(sidebar);
                    if (meters == null) continue;
                    if (result != null && result != meters) return 1;
                    result = meters;
                }
            }
            Console.WriteLine(result ?? "{}");
            return 0;
        } catch (Exception) {
            // The app can close or change its accessibility tree during a read.
            return 1;
        }
    }
}
