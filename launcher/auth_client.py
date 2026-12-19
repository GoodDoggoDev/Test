"""KeyAuth 1.3 license flow, using the official Python example's response verification."""
import json
import time
import requests
from discord_interactions import verify_key

URL = 'https://keyauth.win/api/1.3/'
PUBLIC_KEY = '5586b4bc69c7a4b487e4563a4cd96afd39140f919bd31cea7d1c6a1e8439422b'

class KeyAuthError(Exception): pass

def request(data):
    try:
        response = requests.post(URL, data=data, timeout=(8, 12))
        response.raise_for_status()
    except requests.RequestException as e:
        raise KeyAuthError('Could not reach KeyAuth. Check your internet connection and try again.') from e
    sig = response.headers.get('x-signature-ed25519')
    stamp = response.headers.get('x-signature-timestamp')
    if not sig or not stamp: raise KeyAuthError('KeyAuth response is missing its security signature.')
    try:
        age = time.time() - int(stamp)
        if abs(age)>300:
            direction = 'behind' if age < 0 else 'ahead of'
            raise KeyAuthError(f'Clock mismatch: this PC is about {abs(int(age))} seconds {direction} the KeyAuth response time. Synchronize Windows time and check the time zone.')
        valid = verify_key(response.text.encode('utf-8'),sig,stamp,PUBLIC_KEY)
    except KeyAuthError: raise
    except Exception as e: raise KeyAuthError('Could not verify the KeyAuth response.') from e
    if not valid: raise KeyAuthError('KeyAuth response signature is invalid.')
    try: data = response.json()
    except (ValueError, json.JSONDecodeError) as e: raise KeyAuthError('KeyAuth returned an unreadable response.') from e
    if not isinstance(data,dict): raise KeyAuthError('KeyAuth returned an unexpected response.')
    if not data.get('success'):
        message=str(data.get('message') or 'Authentication was rejected.')
        if message=='invalidver': message='App version rejected. Check the version in your KeyAuth dashboard.'
        raise KeyAuthError(message)
    return data

def authenticate_license(name,ownerid,version,digest,key,code=''):
    """Log in through the Worker, which verifies KeyAuth before issuing a token."""
    from keyauth import others
    try: hwid=others.get_hwid()
    except Exception as e: raise KeyAuthError('Could not determine this Windows user\'s hardware ID.') from e
    try:
        response=requests.post('https://auroraclient.cc/api/launcher/login',json={'hash':digest,'key':key,'hwid':hwid,'code':code},timeout=(10,35),allow_redirects=False)
        data=response.json()
        if response.status_code != 200: raise KeyAuthError(str(data.get('error') or 'Authentication failed.'))
        token=data.get('token')
        if not isinstance(token,str) or len(token)!=64 or any(c not in '0123456789abcdef' for c in token): raise KeyAuthError('Invalid server response.')
        return token
    except requests.RequestException as e: raise KeyAuthError('Could not reach the authentication service.') from e
    except (ValueError,AttributeError) as e: raise KeyAuthError('Invalid authentication service response.') from e
