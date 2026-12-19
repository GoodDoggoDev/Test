"""Discord device authorization for the desktop launcher."""

import time
import webbrowser

import requests


def _json_response(response):
    try:
        data = response.json()
    except ValueError as exc:
        raise RuntimeError("The account service returned an invalid response.") from exc
    if response.status_code >= 400:
        message = data.get("error") if isinstance(data, dict) else None
        raise RuntimeError(message or f"The account service returned HTTP {response.status_code}.")
    if not isinstance(data, dict):
        raise RuntimeError("The account service returned an invalid response.")
    return data


def authenticate_discord(api_base):
    """Pair this launcher with the same Discord account used on the website."""
    base = api_base.rstrip("/")
    start = _json_response(requests.post(
        f"{base}/discord/start", json={}, timeout=(8, 15), allow_redirects=False
    ))
    device_code = start.get("device_code")
    user_code = start.get("user_code")
    verify_url = start.get("verification_uri_complete") or start.get("verification_uri")
    if not all(isinstance(value, str) and value for value in (device_code, user_code, verify_url)):
        raise RuntimeError("The account service could not start launcher sign-in.")

    if not webbrowser.open(verify_url, new=2):
        raise RuntimeError(
            f"Open {start.get('verification_uri', verify_url)} and enter code {user_code}."
        )

    interval = max(3, int(start.get("interval", 3)))
    expires_in = max(1, int(start.get("expires_in", 600)))
    deadline = time.monotonic() + expires_in
    while time.monotonic() < deadline:
        time.sleep(min(interval, max(0, deadline - time.monotonic())))
        response = requests.post(
            f"{base}/discord/poll", json={"device_code": device_code},
            timeout=(8, 15), allow_redirects=False
        )
        data = _json_response(response)
        status = data.get("status")
        if status == "authorized":
            token = data.get("token")
            if not isinstance(token, str) or not token:
                raise RuntimeError("The account service did not issue a launcher session.")
            return token
        if status in {"denied", "expired"}:
            raise RuntimeError("Discord sign-in was denied or expired. Please try again.")
        if status != "pending":
            raise RuntimeError("The account service returned an unexpected sign-in status.")
        interval = max(3, int(data.get("interval", interval)))

    raise RuntimeError("Discord sign-in expired. Please try again.")
