using System;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using PCControlUltimate.App.Services;

namespace PCControlUltimate.App;

public partial class MainWindow : Window
{
    private const string AppHost = "app.pccontrol.local";
    private readonly string _agentSessionToken;

    public MainWindow(string agentSessionToken)
    {
        InitializeComponent();
        _agentSessionToken = agentSessionToken ?? string.Empty;
        Loaded += async (_, _) => await InitializeWebViewAsync();
    }

    private async Task InitializeWebViewAsync()
    {
        try
        {
            string webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            string entryPoint = Path.Combine(webRoot, "index.html");
            if (!File.Exists(entryPoint))
            {
                ShowStartupError("A interface React não foi incluída nesta compilação. Execute primeiro o build do frontend (bun run build) e depois compile o aplicativo Windows.");
                return;
            }

            string userData = string.IsNullOrWhiteSpace(AppRuntimePaths.WebView2UserDataDirectory)
                ? Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "PCControlUltimate", "WebView2")
                : AppRuntimePaths.WebView2UserDataDirectory;
            Directory.CreateDirectory(userData);

            var environment = await CoreWebView2Environment.CreateAsync(
                browserExecutableFolder: null,
                userDataFolder: userData);
            await AppWebView.EnsureCoreWebView2Async(environment);

            AppWebView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
            AppWebView.CoreWebView2.Settings.AreDevToolsEnabled = false;
            AppWebView.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = false;
            AppWebView.CoreWebView2.Settings.IsStatusBarEnabled = false;
            AppWebView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                AppHost, webRoot, CoreWebView2HostResourceAccessKind.Allow);

            // Only the bundled first-party app is allowed to navigate inside the WebView.
            AppWebView.CoreWebView2.NavigationStarting += (_, args) =>
            {
                if (!Uri.TryCreate(args.Uri, UriKind.Absolute, out var target) ||
                    !string.Equals(target.Host, AppHost, StringComparison.OrdinalIgnoreCase) ||
                    !string.Equals(target.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
                {
                    args.Cancel = true;
                }
            };

            // Open any target="_blank" or window.open external link in the user's default Windows browser
            AppWebView.CoreWebView2.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                if (Uri.TryCreate(args.Uri, UriKind.Absolute, out var externalUri) &&
                    (string.Equals(externalUri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(externalUri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)))
                {
                    try
                    {
                        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(externalUri.AbsoluteUri)
                        {
                            UseShellExecute = true
                        });
                    }
                    catch { }
                }
            };

            // Inject the short-lived DPAPI-backed agent session token and runtime mode before React modules execute.
            string tokenLiteral = JsonSerializer.Serialize(_agentSessionToken);
            string portableLiteral = AppRuntimePaths.IsPortable ? "true" : "false";
            await AppWebView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                $"window.__PCCONTROL_AGENT_TOKEN__ = {tokenLiteral}; window.__PCCONTROL_PORTABLE_MODE__ = {portableLiteral};");

            AppWebView.CoreWebView2.ProcessFailed += (_, _) =>
                Dispatcher.Invoke(() => ActivateNativeFallbackOrShowError("A interface WebView2 foi interrompida; alternando para interface nativa."));

            AppWebView.NavigationCompleted += (_, args) =>
            {
                if (args.IsSuccess)
                {
                    StartupOverlay.Visibility = Visibility.Collapsed;
                }
                else
                {
                    ActivateNativeFallbackOrShowError($"Falha ao carregar a interface React (WebErrorStatus: {args.WebErrorStatus}).");
                }
            };

            AppWebView.Source = new Uri($"https://{AppHost}/index.html");
        }
        catch (Exception ex)
        {
            ActivateNativeFallbackOrShowError($"Não foi possível iniciar o WebView2 ({ex.Message}).");
        }
    }

    private void ActivateNativeFallbackOrShowError(string message)
    {
        if (DataContext is ViewModels.MainViewModel)
        {
            AppWebView.Visibility = Visibility.Collapsed;
            StartupOverlay.Visibility = Visibility.Collapsed;
            NativeWpfFallback.Visibility = Visibility.Visible;
            return;
        }
        ShowStartupError(message);
    }

    private void ShowStartupError(string message)
    {
        StartupOverlay.Visibility = Visibility.Visible;
        StartupStatus.Text = message;
    }

    private void PeripheralTestArea_PreviewKeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (DataContext is ViewModels.MainViewModel vm)
        {
            vm.RecordPeripheralKey(e.Key.ToString());
        }
    }

    private void PeripheralTestArea_PreviewMouseDown(object sender, System.Windows.Input.MouseButtonEventArgs e)
    {
        if (DataContext is ViewModels.MainViewModel vm)
        {
            vm.RecordPeripheralMouseButton(e.ChangedButton.ToString());
        }
    }

    private void PeripheralTestArea_PreviewMouseMove(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (DataContext is ViewModels.MainViewModel vm)
        {
            vm.RecordPeripheralMouseMove();
        }
    }

    private void PeripheralTestArea_PreviewMouseWheel(object sender, System.Windows.Input.MouseWheelEventArgs e)
    {
        if (DataContext is ViewModels.MainViewModel vm)
        {
            vm.RecordPeripheralMouseWheel();
        }
    }
}