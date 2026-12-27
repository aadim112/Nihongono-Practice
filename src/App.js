import { useState, useEffect } from 'react';
import './App.css';
import ConsistencyGraph from './Components/ConsistencyGraph';
import banner1 from './Assets/banner1.jpg';
import banner2 from './Assets/banner2.jpg';
import banner3 from './Assets/banner3.jpg';
import VocabSection from './Components/Vocab';
import Kanji from './Components/Kanji';
import GrammerSection from './Components/GrammerSection';
import ExamSection from './Components/ExamSection';
import NihongoNakaNi from './Components/NihongoNakaNi';
import StudySelector from './Components/StudySelector';
import LoginGate from './Components/LoginGate';
import db from './Components/firebase';
import { onValue, ref } from 'firebase/database';

const AUTH_STORAGE_KEY = 'nihongono_authenticated';

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    try {
      return localStorage.getItem(AUTH_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [ConsistentDays, setConsistentDays] = useState({});
  const [user, setUser] = useState(0);
  const [selectedLevel, setSelectedLevel] = useState('N5');
  const users = [
    { id: 0, name: "アーディティヤ" },
    { id: 1, name: "スネハ" },
  ];
  const selectedUserName = users.find(u => u.id === user)?.name ?? String(user);

  useEffect(() => {
    if (!isAuthenticated) return;
    const consistencyRef = ref(db, `${user}/Consistency`);
    const unsubscribe = onValue(
      consistencyRef,
      (snapshot) => {
        if (snapshot.exists()) {
          setConsistentDays(snapshot.val());
        } else {
          setConsistentDays({});
        }
      },
      (error) => {
        console.error("Error listening to consistency:", error);
      }
    );

    return () => unsubscribe();
  }, [user, isAuthenticated]);

  const handleLoginSuccess = () => {
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, 'true');
    } catch {}
    setIsAuthenticated(true);
  };

  const handleLogout = () => {
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {}
    setIsAuthenticated(false);
  };

  const [activeTab, setActiveTab] = useState(1); // 1: Vocab, 2: Grammar, 3: 試験, 4: 日本語で, 5: Kanji, 6: Study Selection

  if (!isAuthenticated) {
    return <LoginGate onSuccess={handleLoginSuccess} />;
  }

  return (
    <div className="AppContainer">
      {/* Header */}
      <header className="Navbar">
        <div className="NavBrand">
          <span className="NavLogoIcon">⛩️</span>
          <div className="NavTitleGroup">
            <h1 className="NavTitle">日本語 Practice</h1>
            <span className="NavSubtitle">いらっしゃいませ！</span>
          </div>
        </div>

        <div className="UserSmallInfo">
          <div className="UserSelectPill">
            <span className="material-symbols-outlined UserIcon">person</span>
            <select
              className="UserSelect"
              value={user}
              onChange={(e) => setUser(Number(e.target.value))}
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>
          
          <div className="LevelSelectPill">
            <span className="BadgeDot"></span>
            <select
              className="LevelSelect"
              value={selectedLevel}
              onChange={(e) => setSelectedLevel(e.target.value)}
            >
              <option value="N5">N5 Level</option>
              <option value="N4">N4 Level</option>
              <option value="N3">N3 Level</option>
            </select>
          </div>

          <button
            type="button"
            className="LogoutBtn"
            onClick={handleLogout}
            title="Sign out"
          >
            Logout
          </button>
        </div>
      </header>

      {/* Main Content Layout */}
      <main className="MainComponent">
        {/* Left Sidebar on Desktop */}
        <nav className="LeftSideDesktop">
          <button
            className={`NavTabBtn ${activeTab === 1 ? 'active' : ''}`}
            onClick={() => setActiveTab(1)}
          >
            <div className="NavBtnImageWrap">
              <img alt="Vocab" src={banner1} />
            </div>
            <div className="NavBtnLabel">
              <span className="NavBtnMain">Vocab</span>
              <span className="NavBtnSub">語彙</span>
            </div>
          </button>

          <button
            className={`NavTabBtn ${activeTab === 5 ? 'active' : ''}`}
            onClick={() => setActiveTab(5)}
          >
            <div className="NavBtnImageWrap">
              <img alt="Kanji" src={banner3} />
            </div>
            <div className="NavBtnLabel">
              <span className="NavBtnMain">Kanji</span>
              <span className="NavBtnSub">漢字</span>
            </div>
          </button>

          <button
            className={`NavTabBtn ${activeTab === 2 ? 'active' : ''}`}
            onClick={() => setActiveTab(2)}
          >
            <div className="NavBtnImageWrap">
              <img alt="Grammar" src={banner2} />
            </div>
            <div className="NavBtnLabel">
              <span className="NavBtnMain">Grammar</span>
              <span className="NavBtnSub">文法</span>
            </div>
          </button>

          <button
            className={`NavTabBtn ${activeTab === 6 ? 'active' : ''}`}
            onClick={() => setActiveTab(6)}
          >
            <div className="NavBtnImageWrap" style={{ background: '#1e3a8a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 19 }}>
              🎯
            </div>
            <div className="NavBtnLabel">
              <span className="NavBtnMain">選択</span>
              <span className="NavBtnSub">Pick Vocab/Grammar</span>
            </div>
          </button>

          <button
            className={`NavTabBtn ${activeTab === 4 ? 'active' : ''}`}
            onClick={() => setActiveTab(4)}
          >
            <div className="NavBtnImageWrap" style={{ background: '#111', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20 }}>
              ✍️
            </div>
            <div className="NavBtnLabel">
              <span className="NavBtnMain">日本語で</span>
              <span className="NavBtnSub">翻訳練習</span>
            </div>
          </button>

          <button
            className={`NavTabBtn ${activeTab === 3 ? 'active' : ''}`}
            onClick={() => setActiveTab(3)}
          >
            <div className="NavBtnImageWrap" style={{ background: '#c5050c', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 19 }}>
              📝
            </div>
            <div className="NavBtnLabel">
              <span className="NavBtnMain">試験</span>
              <span className="NavBtnSub">N4 Quiz</span>
            </div>
          </button>

          {/* GitHub-style Consistency Heatmap inside Sidebar */}
          <div className="SidebarConsistencyWrapper">
            <ConsistencyGraph activityData={ConsistentDays} user={user} />
          </div>
        </nav>

        {/* Content Container */}
        <section className="RightSide">
          {/* Mobile Consistency View (< 768px) */}
          <div className="MobileConsistencySection">
            <ConsistencyGraph activityData={ConsistentDays} user={user} />
          </div>

          {/* Main Active Tab View */}
          <div className="TabContentWrapper">
            {activeTab === 1 && (
              <VocabSection
                key={`${user}-${selectedLevel}`}
                user={user}
                userName={selectedUserName}
                users={users}
                selectedLevel={selectedLevel}
              />
            )}
            {activeTab === 2 && (
              <GrammerSection
                key={`${user}-${selectedLevel}`}
                user={user}
                selectedLevel={selectedLevel}
              />
            )}
            {activeTab === 3 && (
              <ExamSection
                key={`${user}-exam`}
                user={user}
              />
            )}
            {activeTab === 6 && (
              <StudySelector
                key={`${user}-${selectedLevel}-selector`}
                user={user}
                selectedLevel={selectedLevel}
                onGoToNihongode={() => setActiveTab(4)}
              />
            )}
            {activeTab === 4 && (
              <NihongoNakaNi
                key={`${user}-${selectedLevel}`}
                user={user}
                selectedLevel={selectedLevel}
                onOpenSelector={() => setActiveTab(6)}
              />
            )}
            {activeTab === 5 && (
              <Kanji
                key={`${user}-${selectedLevel}`}
                user={user}
                selectedLevel={selectedLevel}
              />
            )}
          </div>
        </section>
      </main>

      {/* Mobile Bottom Navigation Bar (< 768px) */}
      <nav className="MobileBottomNav">
        <button
          className={`BottomNavTab ${activeTab === 1 ? 'active' : ''}`}
          onClick={() => setActiveTab(1)}
        >
          <span className="BottomNavIcon">📖</span>
          <span className="BottomNavText">Vocab</span>
        </button>

        <button
          className={`BottomNavTab ${activeTab === 5 ? 'active' : ''}`}
          onClick={() => setActiveTab(5)}
        >
          <span className="BottomNavIcon">🈸</span>
          <span className="BottomNavText">Kanji</span>
        </button>

        <button
          className={`BottomNavTab ${activeTab === 2 ? 'active' : ''}`}
          onClick={() => setActiveTab(2)}
        >
          <span className="BottomNavIcon">⛩️</span>
          <span className="BottomNavText">Grammar</span>
        </button>

        <button
          className={`BottomNavTab ${activeTab === 6 ? 'active' : ''}`}
          onClick={() => setActiveTab(6)}
        >
          <span className="BottomNavIcon">🎯</span>
          <span className="BottomNavText">選択</span>
        </button>

        <button
          className={`BottomNavTab ${activeTab === 4 ? 'active' : ''}`}
          onClick={() => setActiveTab(4)}
        >
          <span className="BottomNavIcon">✍️</span>
          <span className="BottomNavText">日本語で</span>
        </button>

        <button
          className={`BottomNavTab ${activeTab === 3 ? 'active' : ''}`}
          onClick={() => setActiveTab(3)}
        >
          <span className="BottomNavIcon">📝</span>
          <span className="BottomNavText">試験</span>
        </button>
      </nav>
    </div>
  );
}

export default App;

