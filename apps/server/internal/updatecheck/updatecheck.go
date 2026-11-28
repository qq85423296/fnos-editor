package updatecheck

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	DefaultSource   = "https://api.github.com/repos/qq85423296/fnos-editor/contents/update/latest.json"
	InstallReason   = "自动安装需要签名 FPK、SHA256 校验及 fnOS 安装接口验收"
	requestTimeout  = 8 * time.Second
	maxResponseSize = 1 << 20
)

// Release is the metadata published in update/latest.json. Package values stay
// as raw JSON because update detection does not infer an installation protocol.
type Release struct {
	Version      string                     `json:"version"`
	ReleasedAt   string                     `json:"releasedAt"`
	Notes        []string                   `json:"notes"`
	ChangelogURL string                     `json:"changelogUrl"`
	ReleaseURL   string                     `json:"releaseUrl"`
	Packages     map[string]json.RawMessage `json:"packages"`
}

// Result is returned after both versions and the release metadata are valid.
type Result struct {
	CurrentVersion   string    `json:"currentVersion"`
	Latest           Release   `json:"latest"`
	Available        bool      `json:"available"`
	InstallSupported bool      `json:"installSupported"`
	InstallReason    string    `json:"installReason"`
	Source           string    `json:"source"`
	CheckedAt        time.Time `json:"checkedAt"`
}

type Checker struct {
	currentVersion string
	source         string
	client         *http.Client
	now            func() time.Time
}

func New(currentVersion, source string) *Checker {
	if source == "" {
		source = DefaultSource
	}
	checker := &Checker{
		currentVersion: currentVersion,
		source:         source,
		now:            time.Now,
	}
	checker.client = &http.Client{
		Timeout: requestTimeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("update source redirected too many times")
			}
			return validateParsedSourceURL(req.URL)
		},
	}
	return checker
}

func (c *Checker) Check(ctx context.Context) (Result, error) {
	current, err := parseSemver(c.currentVersion)
	if err != nil {
		return Result{}, fmt.Errorf("invalid current version %q: %w", c.currentVersion, err)
	}
	if err := validateSourceURL(c.source); err != nil {
		return Result{}, err
	}
	sourceURL, _ := url.Parse(c.source)

	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sourceURL.String(), nil)
	if err != nil {
		return Result{}, fmt.Errorf("create update request: %w", err)
	}
	req.Header.Set("User-Agent", "fnos-editor/"+c.currentVersion)
	req.Header.Set("Accept", "application/vnd.github.raw+json")

	resp, err := c.client.Do(req)
	if err != nil {
		return Result{}, fmt.Errorf("fetch latest.json: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return Result{}, fmt.Errorf("update source returned HTTP %s", resp.Status)
	}
	if resp.ContentLength > maxResponseSize {
		return Result{}, fmt.Errorf("latest.json exceeds %d byte limit", int64(maxResponseSize))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseSize+1))
	if err != nil {
		return Result{}, fmt.Errorf("read latest.json: %w", err)
	}
	if int64(len(body)) > maxResponseSize {
		return Result{}, fmt.Errorf("latest.json exceeds %d byte limit", int64(maxResponseSize))
	}

	latest, err := decodeRelease(body)
	if err != nil {
		return Result{}, err
	}
	latestVersion, err := parseSemver(latest.Version)
	if err != nil {
		return Result{}, fmt.Errorf("invalid latest version %q: %w", latest.Version, err)
	}

	return Result{
		CurrentVersion:   c.currentVersion,
		Latest:           latest,
		Available:        compareSemver(current, latestVersion) < 0,
		InstallSupported: false,
		InstallReason:    InstallReason,
		Source:           c.source,
		CheckedAt:        c.now().UTC(),
	}, nil
}

func validateSourceURL(source string) error {
	parsed, err := url.Parse(source)
	if err != nil {
		return fmt.Errorf("invalid update source URL: %w", err)
	}
	return validateParsedSourceURL(parsed)
}

func validateParsedSourceURL(parsed *url.URL) error {
	if parsed == nil || parsed.Hostname() == "" {
		return errors.New("invalid update source URL: host is required")
	}
	if parsed.User != nil {
		return errors.New("invalid update source URL: user info is not allowed")
	}
	if strings.EqualFold(parsed.Scheme, "https") {
		return nil
	}
	if strings.EqualFold(parsed.Scheme, "http") {
		hostname := parsed.Hostname()
		if hostname == "127.0.0.1" || strings.EqualFold(hostname, "localhost") {
			return nil
		}
		return errors.New("update source must use HTTPS; HTTP is allowed only for 127.0.0.1 and localhost tests")
	}
	return fmt.Errorf("update source must use HTTPS, got scheme %q", parsed.Scheme)
}

type releaseWire struct {
	Version      *string                     `json:"version"`
	ReleasedAt   *string                     `json:"releasedAt"`
	Notes        *[]string                   `json:"notes"`
	ChangelogURL *string                     `json:"changelogUrl"`
	ReleaseURL   *string                     `json:"releaseUrl"`
	Packages     *map[string]json.RawMessage `json:"packages"`
}

func decodeRelease(body []byte) (Release, error) {
	decoder := json.NewDecoder(bytes.NewReader(body))
	var wire releaseWire
	if err := decoder.Decode(&wire); err != nil {
		return Release{}, fmt.Errorf("decode latest.json: %w", err)
	}
	var trailing json.RawMessage
	if err := decoder.Decode(&trailing); err != io.EOF {
		if err == nil {
			return Release{}, errors.New("decode latest.json: multiple JSON values are not allowed")
		}
		return Release{}, fmt.Errorf("decode latest.json trailing data: %w", err)
	}

	switch {
	case wire.Version == nil || *wire.Version == "":
		return Release{}, errors.New("latest.json field version is required")
	case wire.ReleasedAt == nil:
		return Release{}, errors.New("latest.json field releasedAt is required")
	case wire.Notes == nil:
		return Release{}, errors.New("latest.json field notes must be a string array")
	case wire.ChangelogURL == nil:
		return Release{}, errors.New("latest.json field changelogUrl is required")
	case wire.ReleaseURL == nil:
		return Release{}, errors.New("latest.json field releaseUrl is required")
	case wire.Packages == nil:
		return Release{}, errors.New("latest.json field packages must be an object")
	}
	return Release{
		Version:      *wire.Version,
		ReleasedAt:   *wire.ReleasedAt,
		Notes:        *wire.Notes,
		ChangelogURL: *wire.ChangelogURL,
		ReleaseURL:   *wire.ReleaseURL,
		Packages:     *wire.Packages,
	}, nil
}

type semanticVersion struct {
	core       [3]string
	prerelease []semverIdentifier
}

type semverIdentifier struct {
	value   string
	numeric bool
}

func parseSemver(input string) (semanticVersion, error) {
	var version semanticVersion
	if strings.HasPrefix(input, "v") {
		input = input[1:]
	}
	if input == "" {
		return version, errors.New("version is empty")
	}

	mainAndPre, build, hasBuild := strings.Cut(input, "+")
	if hasBuild && !validIdentifiers(build, false) {
		return version, errors.New("invalid build metadata")
	}
	core, prerelease, hasPrerelease := strings.Cut(mainAndPre, "-")
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return version, errors.New("version must have major, minor and patch numbers")
	}
	for i, part := range parts {
		if !validNumericIdentifier(part) {
			return version, fmt.Errorf("invalid numeric component %q", part)
		}
		version.core[i] = part
	}
	if hasPrerelease {
		if !validIdentifiers(prerelease, true) {
			return version, errors.New("invalid prerelease identifiers")
		}
		for _, part := range strings.Split(prerelease, ".") {
			version.prerelease = append(version.prerelease, semverIdentifier{
				value:   part,
				numeric: isDigits(part),
			})
		}
	}
	return version, nil
}

func validIdentifiers(input string, prerelease bool) bool {
	if input == "" {
		return false
	}
	for _, part := range strings.Split(input, ".") {
		if part == "" {
			return false
		}
		for _, char := range []byte(part) {
			if !isAlphaNumeric(char) && char != '-' {
				return false
			}
		}
		if prerelease && isDigits(part) && !validNumericIdentifier(part) {
			return false
		}
	}
	return true
}

func validNumericIdentifier(input string) bool {
	return isDigits(input) && (len(input) == 1 || input[0] != '0')
}

func isDigits(input string) bool {
	if input == "" {
		return false
	}
	for _, char := range []byte(input) {
		if char < '0' || char > '9' {
			return false
		}
	}
	return true
}

func isAlphaNumeric(char byte) bool {
	return char >= '0' && char <= '9' || char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z'
}

func compareSemver(left, right semanticVersion) int {
	for i := range left.core {
		if compared := compareNumericString(left.core[i], right.core[i]); compared != 0 {
			return compared
		}
	}
	if len(left.prerelease) == 0 || len(right.prerelease) == 0 {
		switch {
		case len(left.prerelease) == 0 && len(right.prerelease) != 0:
			return 1
		case len(left.prerelease) != 0 && len(right.prerelease) == 0:
			return -1
		default:
			return 0
		}
	}
	for i := 0; i < len(left.prerelease) && i < len(right.prerelease); i++ {
		leftPart, rightPart := left.prerelease[i], right.prerelease[i]
		if leftPart.numeric != rightPart.numeric {
			if leftPart.numeric {
				return -1
			}
			return 1
		}
		var compared int
		if leftPart.numeric {
			compared = compareNumericString(leftPart.value, rightPart.value)
		} else {
			compared = strings.Compare(leftPart.value, rightPart.value)
		}
		if compared != 0 {
			return compared
		}
	}
	switch {
	case len(left.prerelease) < len(right.prerelease):
		return -1
	case len(left.prerelease) > len(right.prerelease):
		return 1
	default:
		return 0
	}
}

func compareNumericString(left, right string) int {
	if len(left) != len(right) {
		if len(left) < len(right) {
			return -1
		}
		return 1
	}
	return strings.Compare(left, right)
}
