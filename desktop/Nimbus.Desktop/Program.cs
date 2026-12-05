using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.Windows.AppLifecycle;

namespace Nimbus.Desktop;

public static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        WinRT.ComWrappersSupport.InitializeComWrappers();

        // One app instance: a second launch (Start menu, toast, --test-toast) is redirected to the first.
        var main = AppInstance.FindOrRegisterForKey("NimbusDesktopMain");
        if (!main.IsCurrent)
        {
            var activation = AppInstance.GetCurrent().GetActivatedEventArgs();
            var done = new ManualResetEventSlim();
            Task.Run(async () => { try { await main.RedirectActivationToAsync(activation); } finally { done.Set(); } });
            done.Wait(TimeSpan.FromSeconds(10));
            return 0;
        }

        Application.Start(p =>
        {
            var context = new DispatcherQueueSynchronizationContext(DispatcherQueue.GetForCurrentThread());
            SynchronizationContext.SetSynchronizationContext(context);
            _ = new App();
        });
        return 0;
    }
}
