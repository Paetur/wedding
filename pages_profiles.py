"""Manage a GitHub Pages backend switch without depending on Supabase."""
import hashlib
import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid

PROFILE_VARIABLE = 'RSVP_BACKEND_PROFILES'
ACTIVATION_VARIABLE = 'RSVP_BACKEND_ACTIVATION'
PROFILE_ID = re.compile('[a-z0-9][a-z0-9-]{0,63}')
RELEASE_TAG = re.compile(r'v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?')
MARKER = re.compile('[a-f0-9]{32}')
VARIABLE_LIMIT = 48 * 1024
PUBLIC_HOST = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?')
BIDI_CONTROL = re.compile('[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_url(url, headers=None, method='GET', body=None, limit=VARIABLE_LIMIT * 3):
    request = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=12) as response:
        value = response.read(limit + 1)
    if len(value) > limit:
        raise ValueError('Deployment response exceeds its size limit')
    return value


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


class RepositoryVariables:
    def __init__(self, repository, token):
        if not re.fullmatch('[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
            raise ValueError('Use a GitHub repository in owner/name form')
        self.url = f'https://api.github.com/repos/{repository}/actions/variables'
        self.headers = {
            'Accept': 'application/vnd.github+json',
            'Authorization': 'Bearer ' + token,
            'Content-Type': 'application/json',
            'User-Agent': 'RSVP-Pages-deployment',
            'X-GitHub-Api-Version': '2022-11-28',
        }

    def get(self, name):
        try:
            response = read_url(self.url + '/' + name, headers=self.headers)
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            raise ValueError(f'GitHub could not read {name} (HTTP {error.code})') from None
        return json.loads(json.loads(response)['value'])

    def update_activation(self, before, after):
        # The serialized Pages workflow is the sole writer. A resumed or stale
        # runner cannot overwrite a different activation record.
        current = self.get(ACTIVATION_VARIABLE)
        if current == after:
            return
        if current != before:
            raise ValueError('The hosted backend activation changed. Start a new deployment run.')
        value = compact_json(after)
        if len(value.encode()) > VARIABLE_LIMIT:
            raise ValueError('The backend activation record exceeds the repository variable limit')
        url = self.url if before is None else self.url + '/' + ACTIVATION_VARIABLE
        method = 'POST' if before is None else 'PATCH'
        body = compact_json({'name': ACTIVATION_VARIABLE, 'value': value}).encode()
        try:
            read_url(url, headers=self.headers, method=method, body=body)
        except urllib.error.HTTPError as error:
            raise ValueError(f'GitHub could not save {ACTIVATION_VARIABLE} (HTTP {error.code})') from None


def validate_profile(value, connection, snapshot=False):
    if not isinstance(value, dict) or set(value) != {'id', 'name', 'url', 'key'}:
        raise ValueError('A backend profile must contain id, name, url and key')
    if any(not isinstance(field, str) for field in value.values()):
        raise ValueError('Backend profile fields must be text')
    if not PROFILE_ID.fullmatch(value['id']) or (not snapshot and value['id'] == 'deployed'):
        raise ValueError('Invalid backend profile ID')
    name = unicodedata.normalize('NFC', value['name'].strip())
    if (not name or BIDI_CONTROL.search(name) or any(unicodedata.category(character) in ('Cc', 'Cs') for character in name)
            or len(name.encode('utf-16-le')) > 160):
        raise ValueError('A backend profile name must contain between 1 and 80 characters')
    if len(value['url']) > 512 or len(value['key']) > 4096:
        raise ValueError('The backend URL or public key exceeds the profile limit')
    if (not value['url'] or not value['key']) and not (snapshot and value['id'] == 'deployed'):
        raise ValueError('Set both the profile Project URL and its public key')
    normalized = connection(value['url'], value['key'])
    if normalized['supabaseUrl']:
        host = urllib.parse.urlsplit(normalized['supabaseUrl']).hostname
        if not PUBLIC_HOST.fullmatch(host) or host.rsplit('.', 1)[-1] in ('local', 'localhost', 'internal'):
            raise ValueError('Use a public HTTPS project hostname for Pages backend profiles')
    return {**value, 'name': name, 'url': normalized['supabaseUrl'], 'key': normalized['supabaseKey']}


def validate_registry(value, connection):
    if (not isinstance(value, dict) or set(value) != {'version', 'profiles'} or value['version'] != 1
            or not isinstance(value['profiles'], list) or len(value['profiles']) > 32):
        raise ValueError('Set RSVP_BACKEND_PROFILES to a version 1 profile registry')
    profiles = {}
    for entry in value['profiles']:
        profile = validate_profile(entry, connection)
        if profile['id'] in profiles or any(
                existing['url'] == profile['url'] or existing['name'].lower() == profile['name'].lower()
                for existing in profiles.values()):
            raise ValueError('Backend profile IDs, names and project URLs must be unique')
        profiles[profile['id']] = profile
    if len(compact_json(value).encode()) > 45_000:
        raise ValueError('The backend profile registry exceeds its size limit')
    return profiles


def validate_activation(value, connection):
    if value is None:
        return None
    if (not isinstance(value, dict) or value.get('version') != 1
            or set(value) not in ({'active', 'previous', 'version'}, {'active', 'pending', 'previous', 'version'})):
        raise ValueError('Invalid hosted backend activation record')
    state = dict(value)
    for role in ('active', 'previous'):
        if state[role] is not None:
            state[role] = validate_profile(state[role], connection, snapshot=True)
    if (pending := state.get('pending')) is not None:
        if not isinstance(pending, dict) or set(pending) != {'marker', 'profile', 'releaseTag'}:
            raise ValueError('Invalid pending hosted backend activation')
        if (not isinstance(pending['marker'], str) or not MARKER.fullmatch(pending['marker']) or
                not isinstance(pending['releaseTag'], str) or not RELEASE_TAG.fullmatch(pending['releaseTag'])):
            raise ValueError('Invalid pending hosted deployment identity')
        state['pending'] = {**pending, 'profile': validate_profile(pending['profile'], connection, snapshot=True)}
    return state


def profile_fingerprint(profile):
    fields = [profile[field] for field in ('id', 'name', 'url', 'key')]
    return hashlib.sha256(compact_json(fields).encode()).hexdigest()


def checked_site_url(site_base, deployment_path):
    parsed = urllib.parse.urlsplit(site_base)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None or
            parsed.password is not None or parsed.query or parsed.fragment or
            not re.fullmatch(r'(?:/[A-Za-z0-9_.-]+)*/?', parsed.path)):
        raise ValueError('A switch or rollback requires the canonical HTTPS URL from Configure Pages')
    if any(segment in ('.', '..') for segment in parsed.path.split('/')):
        raise ValueError('The Pages deployment path is invalid')
    return '/'.join(part for part in (site_base.rstrip('/'), deployment_path) if part) + '/'


def read_website(site, connection):
    # Only the installed Pages origin is consulted. Candidate project URLs are
    # tested by the administrator's browser, never fetched by the build runner.
    cache_key = '?rsvp-deployment=' + uuid.uuid4().hex
    headers = {'Cache-Control': 'no-cache', 'User-Agent': 'RSVP-Pages-deployment'}
    state = json.loads(read_url(site + 'deployment-state.json' + cache_key, headers=headers))
    if not isinstance(state, dict):
        raise ValueError('The hosted site must serve valid deployment metadata')
    script = read_url(site + 'js/config.js' + cache_key, headers=headers).decode()
    config = re.fullmatch(r'// [^\n]*\nwindow\.RSVP_CONFIG = Object\.freeze\((.*)\);\s*', script)
    if not config:
        raise ValueError('Could not read the generated configuration from the hosted site')
    value = json.loads(config[1])
    if not isinstance(value, dict) or any(not isinstance(value.get(field), str) for field in ('supabaseUrl', 'supabaseKey')):
        raise ValueError('The hosted site must serve a valid browser configuration')
    return state, connection(value['supabaseUrl'], value['supabaseKey'])


def matches_connection(served, profile):
    return served == {'supabaseUrl': profile['url'], 'supabaseKey': profile['key']}


def matches_deployment(observed, pending):
    metadata, public_config = observed
    return (metadata.get('backendActivation') == pending['marker'] and
            metadata.get('version') == pending['releaseTag'][1:] and
            matches_connection(public_config, pending['profile']))


def completed_activation(staged):
    return {'version': 1, 'active': staged['pending']['profile'], 'previous': staged['active']}


def resolve_plan(*, operation, profile_id, expected_profile, expected_active, release_tag, default_tag,
                 fallback, site_url, variables, stored_activation, connection, operation_marker=None, retry=False):
    state = validate_activation(stored_activation, connection)
    observed = None
    if state and state.get('pending'):
        if not variables:
            raise ValueError('Restore RSVP_PAGES_VARIABLE_TOKEN to reconcile the pending Pages deployment')
        observed = read_website(site_url, connection)
        if matches_deployment(observed, state['pending']):
            state = completed_activation(state)
        elif state['active'] and matches_connection(observed[1], state['active']) and observed[0].get('backendActivation') != state['pending']['marker']:
            state = {key: value for key, value in state.items() if key != 'pending'}
        else:
            raise ValueError('The served Pages connection differs from the pending and previous configurations')
        variables.update_activation(stored_activation, state)
        stored_activation = state

    active = state['active'] if state else None
    if operation == 'deploy':
        return {'releaseTag': release_tag or default_tag, 'profile': active or fallback, 'staged': None}

    if not variables:
        raise ValueError('Set RSVP_PAGES_VARIABLE_TOKEN before switching or rolling back hosted backends')
    if observed is None:
        observed = read_website(site_url, connection)
    metadata, live = observed
    if active is None:
        active = validate_profile({'id': 'deployed', 'name': 'Deployed configuration', 'url': live['supabaseUrl'],
                                   'key': live['supabaseKey']}, connection, snapshot=True)
    elif not matches_connection(live, active):
        raise ValueError('The active Pages connection differs from its activation record')
    if operation_marker and metadata.get('backendActivation') == operation_marker:
        return None
    if retry:
        raise ValueError('Start a new workflow run to repeat a backend switch or rollback')
    if expected_active and profile_fingerprint(active) != expected_active:
        raise ValueError('The current hosted backend changed. Review it and retry.')
    if operation == 'switch':
        registry = validate_registry(variables.get(PROFILE_VARIABLE), connection)
        if profile_id not in registry:
            raise ValueError('Choose an existing backend profile ID')
        profile = registry[profile_id]
    else:
        profile = state['previous'] if state else None
        if profile is None:
            raise ValueError('There is no previous hosted backend to restore')
    if expected_profile and profile_fingerprint(profile) != expected_profile:
        raise ValueError('The selected backend profile changed. Review it and retry.')
    if profile == active:
        raise ValueError('The selected backend configuration is already deployed')
    tag = release_tag or 'v' + str(metadata.get('version', ''))
    if not RELEASE_TAG.fullmatch(tag):
        raise ValueError('Enter an explicit published RSVP release tag')
    staged = {'version': 1, 'active': active, 'previous': state['previous'] if state else None,
              'pending': {'marker': operation_marker or uuid.uuid4().hex, 'profile': profile, 'releaseTag': tag}}
    return {'releaseTag': tag, 'profile': profile, 'before': stored_activation, 'staged': staged, 'site': site_url}


def finalize_activation(plan, variables, connection, attempts=10, retry_delay=5):
    if not plan['staged']:
        return
    pending = plan['staged']['pending']
    for attempt in range(attempts):
        if attempt:
            time.sleep(retry_delay)
        try:
            observed = read_website(plan['site'], connection)
        except (OSError, ValueError):
            continue
        if matches_deployment(observed, pending):
            variables.update_activation(plan['staged'], completed_activation(plan['staged']))
            return
    raise ValueError('Pages published but the new configuration could not be verified. Keep the pending record and retry the deployment workflow to reconcile it.')
