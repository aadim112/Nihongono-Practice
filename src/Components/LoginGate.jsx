import { useState } from 'react';
import './LoginGate.css';

const VALID_ID = 'aadi149';
const VALID_PASSWORD = '7020A149@2005a';

const LoginGate = ({ onSuccess }) => {
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = (e) => {
    e.preventDefault();
    if (userId.trim() === VALID_ID && password === VALID_PASSWORD) {
      setError('');
      onSuccess();
    } else {
      setError('Invalid ID or password. Please try again.');
    }
  };

  return (
    <div className="LoginOverlay">
      <div className="LoginCard">
        <div className="LoginBrand">
          <span className="LoginLogoIcon" aria-hidden="true">⛩️</span>
          <h1 className="LoginTitle">日本語 Practice</h1>
          <p className="LoginSubtitle">Sign in to continue your study session</p>
        </div>

        <form className="LoginForm" onSubmit={handleSubmit}>
          <div className="LoginField">
            <label className="LoginLabel" htmlFor="login-user-id">ID</label>
            <input
              id="login-user-id"
              type="text"
              className="LoginInput"
              placeholder="Enter your ID"
              value={userId}
              onChange={(e) => {
                setUserId(e.target.value);
                if (error) setError('');
              }}
              autoComplete="username"
              autoFocus
            />
          </div>

          <div className="LoginField">
            <label className="LoginLabel" htmlFor="login-password">Password</label>
            <div className="LoginPasswordWrap">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                className="LoginInput LoginPasswordInput"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError('');
                }}
                autoComplete="current-password"
              />
              <button
                type="button"
                className="LoginTogglePassword"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          {error && <div className="LoginError" role="alert">{error}</div>}

          <button
            type="submit"
            className="LoginSubmitBtn"
            disabled={!userId.trim() || !password}
          >
            Sign In
          </button>
        </form>
      </div>
    </div>
  );
};

export default LoginGate;
