package config

import "testing"

func TestGatewayNameSeparatesPublicURLFromPackageIdentity(t *testing.T) {
	t.Setenv("TRIM_APPNAME", "com.example.fnos-editor")
	t.Setenv("FNOS_EDITOR_GATEWAY_APPNAME", "")
	for _, key := range []string{"TRIM_SOCKET_PATH", "TRIM_PKGETC", "TRIM_PKGVAR", "TRIM_PKGTMP"} {
		t.Setenv(key, "")
	}
	cfg := Load()
	if cfg.AppName != "com.example.fnos-editor" {
		t.Fatalf("package identity changed: %q", cfg.AppName)
	}
	if cfg.GatewayName != "com-example-fnos-editor" {
		t.Fatalf("gateway name should replace dots with dashes: %q", cfg.GatewayName)
	}
	if cfg.GatewayPrefix() != "/app/com-example-fnos-editor" {
		t.Fatalf("unexpected gateway prefix: %q", cfg.GatewayPrefix())
	}
	if cfg.PkgVar != "/var/apps/com.example.fnos-editor/var" {
		t.Fatalf("package data path must retain the registered identity: %q", cfg.PkgVar)
	}
}

func TestGatewayNameSupportsExplicitStableOverride(t *testing.T) {
	t.Setenv("TRIM_APPNAME", "com.example.fnos-editor")
	t.Setenv("FNOS_EDITOR_GATEWAY_APPNAME", "com-example-fnos-editor")
	cfg := Load()
	if cfg.GatewayPrefix() != "/app/com-example-fnos-editor" {
		t.Fatalf("explicit gateway prefix was not retained: %q", cfg.GatewayPrefix())
	}
}
